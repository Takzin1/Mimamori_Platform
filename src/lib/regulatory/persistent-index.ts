import { z } from "zod";
import { DifferentialCache, INDEX_MODEL } from "./analysis";
import { canonical, id, sha, type DocumentVersion } from "./model";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const part = z.object({
  segmentId: id, hash: hex, digest: hex, terms: z.array(z.tuple([z.string().min(1).max(4), z.number().int().min(1).max(8000)])).max(8000),
}).strict();
const saved = z.object({
  documentId: id, documentVersion: id, parser: z.string().min(1).max(80), model: z.string().min(1).max(80),
  segments: z.array(part).max(1500),
}).strict();
export type IndexDocument = z.infer<typeof saved>;
const defaultParser = "business-doc/1";
const signature = (model: string, parser: string, hash: string, terms: z.infer<typeof part>["terms"]) =>
  sha(canonical([model, parser, hash, terms]));

export interface IndexSession {
  cache: DifferentialCache;
  scope: string;
  state: "RESTORED" | "COLD" | "INVALID" | "WARM";
  snapshot?: IndexDocument[];
  persist?: boolean;
}

export function restoreIndex(rows: unknown, documents: DocumentVersion[], scope: string, model = INDEX_MODEL): IndexSession {
  const cache = new DifferentialCache();
  if (!Array.isArray(rows) || rows.length > 6000) return { cache, scope, state: "INVALID" };
  const authorised = new Map(documents.map(doc => [doc.document_id, doc]));
  const restored = cache.forScope(scope);
  for (const row of rows) {
    const parsed = saved.safeParse(row);
    if (!parsed.success) return { cache: new DifferentialCache(), scope, state: "INVALID" };
    const value = parsed.data;
    const doc = authorised.get(value.documentId);
    if (!doc || value.model !== model || value.parser !== (doc.parser_version ?? defaultParser)) continue;
    const identities = new Set(doc.segments.map(item => item.segment_id));
    if (restored.versions.has(value.documentId) || value.segments.length !== new Set(value.segments.map(item => item.segmentId)).size)
      return { cache: new DifferentialCache(), scope, state: "INVALID" };
    restored.versions.set(value.documentId, value.documentVersion);
    for (const item of value.segments) {
      if (item.digest !== signature(model, value.parser, item.hash, item.terms) ||
          new Set(item.terms.map(([token]) => token)).size !== item.terms.length)
        return { cache: new DifferentialCache(), scope, state: "INVALID" };
      // A moved paragraph may reuse its unchanged terms; never hydrate a different document's slot.
      if (!identities.has(item.segmentId)) continue;
      restored.vectors.set(item.segmentId, {
        key: [value.parser, model, item.hash].join(":"),
        vector: { terms: new Map(item.terms), size: item.terms.reduce((sum, [, count]) => sum + count, 0),
          magnitude: Math.sqrt(item.terms.reduce((sum, [, count]) => sum + count * count, 0)) },
      });
    }
  }
  return { cache, scope, state: restored.vectors.size ? "RESTORED" : "COLD" };
}

export function exportIndex(session: IndexSession, documents: DocumentVersion[]) {
  const stored = session.cache.forScope(session.scope);
  return documents.flatMap(doc => {
    if (stored.versions.get(doc.document_id) !== doc.document_version) return [];
    const parser = doc.parser_version ?? defaultParser;
    const segments = doc.segments.flatMap(item => {
      const vector = stored.vectors.get(item.segment_id);
      if (!vector || vector.key !== [parser, INDEX_MODEL, item.content_hash].join(":")) return [];
      const terms = [...vector.vector.terms];
      if (terms.some(([token]) => !token.isWellFormed())) return [];
      return [{ segmentId: item.segment_id, hash: item.content_hash,
        digest: signature(INDEX_MODEL, parser, item.content_hash, terms), terms }];
    });
    if (segments.length !== doc.segments.length) return [];
    return [{ documentId: doc.document_id, documentVersion: doc.document_version, parser, model: INDEX_MODEL, segments }];
  });
}

/** Each request gets private maps. Publish only after the workspace CAS commits. */
export class WarmIndex {
  private readonly entries = new Map<string, { index: IndexSession; expires: number; revision: number }>();
  constructor(private readonly clock = Date.now, private readonly capacity = 4, private readonly lifetimeMs = 120_000) {}

  read(scope: string): IndexSession | undefined {
    const row = this.entries.get(scope);
    if (!row) return;
    if (row.expires <= this.clock()) {
      this.entries.delete(scope);
      return;
    }
    const fresh = new DifferentialCache();
    const from = row.index.cache.forScope(scope);
    const to = fresh.forScope(scope);
    to.vectors = new Map(from.vectors);
    to.versions = new Map(from.versions);
    return { cache: fresh, scope, state: "WARM" };
  }

  publish(index: IndexSession, revision: number) {
    const prior = this.entries.get(index.scope);
    const size = index.cache.forScope(index.scope).vectors.size;
    if (!size || size > 6000 || (prior && prior.revision >= revision)) return;
    this.entries.delete(index.scope);
    this.entries.set(index.scope, { index, expires: this.clock() + this.lifetimeMs, revision });
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
  }
}

export function indexScope(tenant: string, actor: string, grants: Record<string, unknown>) {
  return sha(canonical([tenant, actor, INDEX_MODEL, grants]));
}
