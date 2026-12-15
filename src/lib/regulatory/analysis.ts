import { dependencyKey, type Dependency } from "./dependencies";
import { timingStatus } from "./temporal";
import { articlePattern, DOCUMENT_PARSER } from "./documents";
import { canonical, RegError, sha, type Change, type DiffKind, type DocumentVersion, type Impact,
  type Regulation, type Run, type Segment, type Unit } from "./model";

const norm = (text: string) => text.replace(/[！-～]/g, character => String.fromCharCode(character.charCodeAt(0) - 0xfee0))
  .replace(/[\s　]+/g, " ").trim();

export const numbers = (text: string) => norm(text).match(/\d+(?:[,.:]\d+)*|[〇零一二三四五六七八九十百千万億]+(?=円|日|月|年|時|分|回|人|割|％|%|条|項|号)/g) ?? [];
const references = (text: string) => norm(text).match(articlePattern) ?? [];
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function classify(before: Unit, after: Unit): DiffKind[] {
  if (norm(before.text) === norm(after.text) && before.timing === after.timing) return ["FORMAT_ONLY"];
  const kinds: DiffKind[] = [];
  const changed = (pattern: RegExp) => !same(before.text.match(pattern), after.text.match(pattern));
  if (!same(numbers(before.text), numbers(after.text))) kinds.push("NUMERIC_CHANGE");
  if (changed(/(?:\d+|[〇零一二三四五六七八九十百]+)(?:営業日|日|か月|月|年|時間|時|分)|期限|までに|以内/g) ||
      before.timing !== after.timing) kinds.push("DEADLINE_CHANGE");
  if (/をいう|と定義|とは[、,]/.test(before.text + after.text)) kinds.push("DEFINITION_CHANGE");
  if (changed(/しなければならない|義務|してはならない|必要がある|ものとする|努める|できる/g)) kinds.push("OBLIGATION_CHANGE");
  if (/ただし|除く|に限り|場合に限|にかかわらず/.test(before.text + after.text)) kinds.push("EXCEPTION_CHANGE");
  if (!same(references(before.text), references(after.text))) kinds.push("REFERENCE_CHANGE");
  return kinds.length ? kinds : ["REPLACEMENT"];
}

export function compareVersions(before: Regulation, after: Regulation): Change[] {
  if (before.document_id !== after.document_id || before.source !== after.source || before.version_id === after.version_id)
    throw new RegError(400, "VERSION_PAIR_REQUIRED");

  const result: Change[] = [];
  const used = new Set<string>();
  const rightByPath = new Map(after.normalized_content.map(unit => [unit.path, unit]));
  const key = (unit: Unit) => JSON.stringify([unit.kind, unit.timing, norm(unit.text)]);
  const group = (entries: Unit[]) => {
    const byText = new Map<string, Unit[]>();
    for (const entry of entries) {
      const text = key(entry);
      const matches = byText.get(text) ?? [];
      matches.push(entry);
      byText.set(text, matches);
    }
    return byText;
  };
  const leftGroups = group(before.normalized_content);
  const rightGroups = group(after.normalized_content);
  const matched = new Set<string>();
  const add = (left: Unit | null, right: Unit | null, kinds: DiffKind[]) => {
    result.push({ id: "c-" + sha(JSON.stringify([before.version_id, after.version_id, left?.path, right?.path])).slice(0, 24),
      before: left, after: right, kinds, substantive: kinds.some(kind => !["FORMAT_ONLY", "RELOCATION", "RENUMBERING"].includes(kind)) });
  };

  // Preserve stable unchanged paths before pairing unique relocations, including swaps.
  for (const left of before.normalized_content) {
    const right = rightByPath.get(left.path);
    if (right && key(left) === key(right)) {
      matched.add(left.path);
      used.add(right.path);
      if (left.text !== right.text || left.label !== right.label) add(left, right, ["FORMAT_ONLY"]);
    }
  }
  for (const left of before.normalized_content) {
    if (matched.has(left.path)) continue;
    const options = rightGroups.get(key(left)) ?? [];
    const right = options[0];
    if (leftGroups.get(key(left))?.length === 1 && options.length === 1 && !used.has(right.path)) {
      used.add(right.path);
      matched.add(left.path);
      add(left, right, [left.label === right.label ? "RELOCATION" : "RENUMBERING"]);
    }
  }
  for (const left of before.normalized_content) {
    if (matched.has(left.path)) continue;
    const right = rightByPath.get(left.path);
    if (!right || used.has(right.path)) add(left, null, rightGroups.has(key(left)) ? ["UNKNOWN"] : ["DELETION"]);
    else {
      used.add(right.path);
      add(left, right, classify(left, right));
    }
  }
  for (const right of after.normalized_content) {
    if (!used.has(right.path)) add(null, right, leftGroups.has(key(right)) ? ["UNKNOWN"] : ["ADDITION"]);
  }
  return result;
}

function terms(text: string) {
  const counts = new Map<string, number>();
  const compact = norm(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, " ");
  for (const word of compact.split(/\s+/)) {
    if (!word) continue;
    for (let index = 0; index < Math.max(1, word.length - 1); index++) {
      const term = word.slice(index, index + 2);
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }
  return counts;
}

interface Indexed {
  doc: DocumentVersion;
  segment: Segment;
  terms: Map<string, number>;
  size: number;
  magnitude: number;
}

type Vector = Pick<Indexed, "terms" | "size" | "magnitude">;
export const INDEX_MODEL = "ja-character-bigram/1";
export interface IndexStats {
  mode: "full" | "incremental" | "fallback";
  embedded: number;
  reused: number;
  deleted: number;
  invalidatedDocuments: string[];
  reranked: boolean;
  tokens: number;
  cost: number;
  model: string;
  parser: string;
}
type Cache = { vectors: Map<string, { key: string; vector: Vector }>; versions: Map<string, string>;
  queryKey?: string; graphKey?: string; lastRun?: Run };
export class DifferentialCache {
  private readonly caches = new Map<string, Cache>();
  forScope(scope: string) {
    const cache: Cache = this.caches.get(scope) ?? { vectors: new Map(), versions: new Map() };
    this.caches.delete(scope);
    this.caches.set(scope, cache);
    if (this.caches.size > 8) this.caches.delete(this.caches.keys().next().value!);
    return cache;
  }
}
const processCache = new DifferentialCache();

function indexCorpus(documents: DocumentVersion[], cache?: Cache) {
  if (documents.reduce((sum, doc) => sum + doc.segments.length, 0) > 6000)
    throw new RegError(422, "ANALYSIS_CORPUS_LIMIT");
  const validHashes = !cache || documents.every(doc => doc.segments.every(segment => segment.content_hash === sha(segment.text)));
  const frequency = new Map<string, number>();
  const entries: Indexed[] = [];
  const nextVectors = new Map<string, { key: string; vector: Vector }>();
  const versions = new Map(documents.map(doc => [doc.document_id, doc.document_version]));
  const vectorsByContent = validHashes && cache ? new Map([...cache.vectors.values()].map(item => [item.key, item.vector])) : null;
  const stats: IndexStats = {
    mode: !validHashes ? "fallback" : cache?.versions.size ? "incremental" : "full",
    embedded: 0, reused: 0, deleted: 0, invalidatedDocuments: [], reranked: true, tokens: 0, cost: 0,
    model: INDEX_MODEL, parser: DOCUMENT_PARSER,
  };
  for (const doc of documents) {
    for (const segment of doc.segments) {
      const key = [doc.parser_version ?? "business-doc/1", INDEX_MODEL, segment.content_hash].join(":");
      const prior = validHashes ? cache?.vectors.get(segment.segment_id) : undefined;
      let vector = prior?.key === key ? prior.vector : vectorsByContent?.get(key);
      if (vector) stats.reused++;
      else {
        const tokens = terms(segment.text);
        const weights = [...tokens.values()];
        vector = { terms: tokens, size: weights.reduce((sum, value) => sum + value, 0),
          magnitude: Math.sqrt(weights.reduce((sum, value) => sum + value * value, 0)) };
        stats.embedded++;
        vectorsByContent?.set(key, vector);
      }
      for (const token of vector.terms.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1);
      entries.push({ doc, segment, ...vector });
      nextVectors.set(segment.segment_id, { key, vector });
    }
  }
  if (cache) {
    stats.deleted = [...cache.vectors.keys()].filter(key => !nextVectors.has(key)).length;
    stats.invalidatedDocuments = [...new Set([...cache.versions.keys(), ...versions.keys()])]
      .filter(key => cache.versions.get(key) !== versions.get(key));
    cache.vectors = validHashes ? nextVectors : new Map();
    cache.versions = validHashes ? versions : new Map();
    if (!validHashes) { cache.queryKey = undefined; cache.lastRun = undefined; }
  }
  const mean = entries.reduce((sum, entry) => sum + entry.size, 0) / (entries.length || 1) || 1;
  return { entries, frequency, mean, stats };

}

export function applicability(reg: Regulation, doc: DocumentVersion, asOf: string, change: Change): Impact["applicability"] {
  const { jurisdiction, services, conditions } = reg.scope;
  if (jurisdiction !== "全国" && doc.jurisdiction && jurisdiction !== doc.jurisdiction) return "OUT_OF_SCOPE";
  if (services.length && doc.service && !services.includes(doc.service)) return "OUT_OF_SCOPE";
  const timing = timingStatus(reg, asOf);
  if (timing === "PLANNED") return "FUTURE";
  if (timing === "ENDED") return "OUT_OF_SCOPE";
  if (timing !== "ACTIVE" || !doc.jurisdiction || !doc.service || !services.length || conditions ||
      change.before?.timing !== "main" || change.after?.timing !== "main" ||
      change.kinds.some(kind => kind === "EXCEPTION_CHANGE" || kind === "UNKNOWN")) return "UNKNOWN";
  return "MATCH";
}

export const referenceNumber = (value: string) => {
  const digits = "〇一二三四五六七八九";
  const unit: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  const text = norm(value).replaceAll("零", "〇");
  if (!/[十百千万]/.test(text))
    return text.replace(/[〇一二三四五六七八九]/g, character => String(digits.indexOf(character))).replace(/^0+(?=\d)/, "");
  let total = 0, group = 0, digit = 0;
  for (const character of text) {
    if (character === "万") {
      total += (group + digit || 1) * unit[character];
      group = digit = 0;
    } else if (unit[character]) {
      group += (digit || 1) * unit[character];
      digit = 0;
    } else {
      digit = (digit * 10) + (digits.includes(character) ? digits.indexOf(character) : Number(character));
    }
  }
  return String(total + group + digit);
};

function canonicalArticle(value: string) {
  return value.replace(/^第/, "").replace("条", "").split("の").map(referenceNumber).join("-");
}

export function exactReference(text: string, reg: Regulation, change: Change) {
  const article = (change.before?.label ?? change.after?.label ?? "").match(articlePattern)?.[0];
  if (!article) return false;
  for (const name of [reg.title, reg.law_number]) {
    if (!name) continue;
    let start = text.indexOf(name);
    while (start >= 0) {
      const tail = text.slice(start + name.length, start + name.length + 36).replace(/^\s*(?:の\s*)?/, "");
      const reference = tail.match(new RegExp("^" + articlePattern.source))?.[0];
      if (reference && canonicalArticle(reference) === canonicalArticle(article)) return true;
      start = text.indexOf(name, start + name.length);
    }
  }
  return false;
}

function rank(corpus: ReturnType<typeof indexCorpus>, before: Regulation, after: Regulation, change: Change) {
  const query = terms([change.before?.text, change.after?.text].filter(Boolean).join(" "));
  const magnitude = Math.hypot(...query.values()) || 1;
  const candidates = corpus.entries.map(entry => {
    const { text } = entry.segment;
    const ref = exactReference(text, before, change) || exactReference(text, after, change);
    const quote = (change.before?.text.length ?? 0) >= 8 && text.includes(change.before!.text);
    let bm25 = 0;
    let dot = 0;
    for (const [term, count] of query) {
      const tf = entry.terms.get(term);
      if (!tf) continue;
      const df = corpus.frequency.get(term)!;
      bm25 += Math.log(1 + (corpus.entries.length - df + 0.5) / (df + 0.5)) *
        tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * entry.size / corpus.mean));
      dot += tf * count;
    }
    return { entry, ref, quote, bm25, vector: dot / ((entry.magnitude || 1) * magnitude), rrf: 0 };
  });
  const byId = (a: typeof candidates[number], b: typeof candidates[number]) =>
    a.entry.segment.segment_id.localeCompare(b.entry.segment.segment_id);
  const rankings = [
    candidates.filter(item => item.bm25 > 0).sort((a, b) => b.bm25 - a.bm25 || byId(a, b)),
    candidates.filter(item => item.vector > 0).sort((a, b) => b.vector - a.vector || byId(a, b)),
    candidates.filter(item => item.ref || item.quote)
      .sort((a, b) => Number(b.ref && b.quote) - Number(a.ref && a.quote) || byId(a, b)),
  ];
  for (const ranking of rankings) ranking.slice(0, 40).forEach((item, index) => { item.rrf += 1 / (61 + index); });
  return candidates.sort((a, b) => Number(b.ref) - Number(a.ref) || b.rrf - a.rrf || byId(a, b));
}

/** Evaluation baselines use only the named ranking signal. */
export function vectorBaseline(before: Regulation, after: Regulation, documents: DocumentVersion[], method: "vector" | "keyword" = "vector") {
  const change = compareVersions(before, after).find(item => item.substantive);
  if (!change) return [];
  const query = terms([change.before?.text, change.after?.text].filter(Boolean).join(" "));
  const entries = documents.flatMap(doc => doc.segments.map(segment => {
    const tf = terms(segment.text);
    return { segmentId: segment.segment_id, tf, size: [...tf.values()].reduce((sum, count) => sum + count, 0) };
  }));
  const frequency = new Map<string, number>();
  const queryMagnitude = method === "vector" ? Math.hypot(...query.values()) || 1 : 1;
  const average = entries.reduce((sum, entry) => sum + entry.size, 0) / (entries.length || 1) || 1;
  if (method === "keyword") for (const entry of entries) for (const token of entry.tf.keys())
    frequency.set(token, (frequency.get(token) ?? 0) + 1);
  return entries.map(entry => {
    let score = 0;
    for (const [token, count] of query) {
      const tf = entry.tf.get(token);
      if (!tf) continue;
      if (method === "vector") score += count * tf;
      else {
        const df = frequency.get(token)!;
        score += Math.log(1 + (entries.length - df + .5) / (df + .5)) * tf * 2.2 /
          (tf + 1.2 * (.25 + .75 * entry.size / average));
      }
    }
    if (method === "vector") score /= queryMagnitude * (Math.hypot(...entry.tf.values()) || 1);
    return { segmentId: entry.segmentId, score };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.segmentId.localeCompare(b.segmentId));
}

interface AnalysisOptions {
  tenant?: string;
  cache?: DifferentialCache;
  dependencies?: Dependency[];
  graph?: boolean;
}
export function analyze(before: Regulation, after: Regulation, documents: DocumentVersion[], asOf: string, id: string,
  options: AnalysisOptions = {}): Run {
  const cache = options.tenant ? (options.cache ?? processCache).forScope(options.tenant) : undefined;
  return analyzeCorpus(before, after, documents, asOf, id, indexCorpus(documents, cache), options, cache);
}

function analyzeCorpus(before: Regulation, after: Regulation, documents: DocumentVersion[], asOf: string, id: string,
  corpus: ReturnType<typeof indexCorpus>, options: AnalysisOptions, cache?: Cache): Run {
  const documentIds = new Set(documents.map(doc => doc.document_id));
  const registered = (options.dependencies ?? []).filter(edge =>
    edge.kind !== "INFERRED" && [edge.from, edge.to].every(node => node.kind === "clause" || documentIds.has(node.id)));
  const queryKey = cache && corpus.stats.mode !== "fallback" ? sha(canonical([
    options.tenant, INDEX_MODEL, DOCUMENT_PARSER, asOf, options.graph,
    [before, after].map(revision => [revision.version_id, revision.content_hash, revision.parser_version,
      revision.scope, revision.effective_date, revision.temporal]),
    documents.map(doc => [doc.document_id, doc.document_version, doc.parser_version, doc.content_hash, doc.jurisdiction, doc.service]),
    registered,
  ])) : undefined;
  if (cache && queryKey && cache.queryKey === queryKey && cache.lastRun) {
    const hit = structuredClone(cache.lastRun);
    return { ...hit, id, indexStats: { ...corpus.stats, reranked: false } };
  }

  const changes = compareVersions(before, after);
  if (changes.length > 150) throw new RegError(422, "DIFF_LIMIT");
  const incoming = new Map<string, Dependency[]>();
  const dependencyMap = new Map<string, Dependency>();
  const entriesByDoc = new Map<string, Indexed[]>();
  const addDependency = (edge: Dependency, traversable: boolean) => {
    const to = dependencyKey(edge.to);
    const key = canonical([edge.from, edge.to, edge.kind]);
    if (dependencyMap.has(key) || dependencyMap.size >= 3000) return;
    dependencyMap.set(key, edge);
    if (traversable) {
      const list = incoming.get(to) ?? [];
      if (list.length < 60) list.push(edge);
      incoming.set(to, list);
    }
  };
  for (const entry of corpus.entries) {
    const list = entriesByDoc.get(entry.doc.document_id) ?? [];
    list.push(entry);
    entriesByDoc.set(entry.doc.document_id, list);
    for (const ref of entry.segment.cross_references.filter(ref => documentIds.has(ref))) {
      addDependency({ from: { kind: "document", id: entry.doc.document_id, segmentId: entry.segment.segment_id },
        to: { kind: "document", id: ref }, evidence: "文書IDの明示参照", kind: "EXPLICIT" }, true);
    }
  }
  for (const edge of registered) addDependency(edge, true);
  const clausesByArticle = new Map<string, Unit>();
  for (const unit of before.normalized_content) {
    if (unit.timing !== "main" || !["article", "Paragraph"].includes(unit.kind)) continue;
    for (const label of unit.label.match(articlePattern) ?? []) {
      const key = canonicalArticle(label);
      if (!clausesByArticle.has(key)) clausesByArticle.set(key, unit);
    }
  }
  for (const entry of before.normalized_content.filter(unit => unit.timing === "main" && unit.text.length <= 3000)) {
    for (const ref of references(entry.text).slice(0, 4)) {
      const target = clausesByArticle.get(canonicalArticle(ref));
      if (target && target.path !== entry.path) addDependency({
        from: { kind: "clause", id: before.document_id, path: entry.path },
        to: { kind: "clause", id: before.document_id, path: target.path },
        evidence: "同一制度文書の条番号参照", kind: "EXPLICIT",
      }, true);
    }
  }
  const impacts: Impact[] = [];
  const cycles = new Set<string>();
  for (const change of changes.filter(diff => diff.substantive)) {
    const result = new Map<string, Impact>();
    const seeds = new Set<string>();
    for (const candidate of rank(corpus, before, after, change)
      .filter(item => item.ref || item.quote || item.vector >= 0.18).slice(0, 20)) {
      const { doc, segment } = candidate.entry;
      const scope = applicability(after, doc, asOf, change);
      const evidence = [
        ...(candidate.ref ? ["法令名・条番号の明示参照"] : []),
        ...(candidate.quote ? ["旧条文の完全一致"] : []),
      ];
      let kind: Impact["kind"];
      if (scope === "OUT_OF_SCOPE") kind = "NO_IMPACT";
      else if (scope !== "MATCH") kind = "HUMAN_REVIEW_REQUIRED";
      else if (candidate.ref && candidate.quote) kind = "DIRECT_IMPACT";
      else if (evidence.length) kind = "POSSIBLE_IMPACT";
      else kind = "HUMAN_REVIEW_REQUIRED";
      if (kind === "DIRECT_IMPACT") seeds.add("doc:" + doc.document_id);
      if (change.before && kind !== "NO_IMPACT") addDependency({
        from: { kind: "document", id: doc.document_id, segmentId: segment.segment_id },
        to: { kind: "clause", id: before.document_id, path: change.before.path },
        evidence: candidate.ref ? "法令名と条番号" : "文字・語句の一致候補",
        kind: candidate.ref ? "EXPLICIT" : "INFERRED",
      }, candidate.ref);
      result.set(segment.segment_id, { changeId: change.id, documentId: doc.document_id, version: doc.document_version,
        segmentId: segment.segment_id, kind, applicability: scope, evidence,
        scores: { bm25: candidate.bm25, vector: candidate.vector, rrf: candidate.rrf } });
    }

    if (options.graph !== false) {
      if (change.before) seeds.add(dependencyKey({ kind: "clause", id: before.document_id, path: change.before.path }));
      if (change.after) seeds.add(dependencyKey({ kind: "clause", id: after.document_id, path: change.after.path }));
      const explored = new Set<string>();
      const queue = [...seeds].map(key => ({ key, trail: [key] }));
      for (let index = 0; index < queue.length && index < 100; index++) {
        const { key, trail } = queue[index];
        if (trail.length > 3 || explored.has(key)) continue;
        explored.add(key);
        for (const edge of incoming.get(key) ?? []) {
          const next = dependencyKey(edge.from);
          if (trail.includes(next)) {
            cycles.add([...trail, next].map(item => item.replace(/^doc:/, "")).join(" → "));
            continue;
          }
          if (edge.from.kind === "document") {
            const { id: docId, segmentId } = edge.from;
            const docEntries = entriesByDoc.get(docId) ?? [];
            const entry = segmentId ? docEntries.find(item => item.segment.segment_id === segmentId) : docEntries[0];
            if (!entry) continue;
            const scope = applicability(after, entry.doc, asOf, change);
            if (scope === "OUT_OF_SCOPE") continue;
            const previous = result.get(entry.segment.segment_id);
            const lawReferenceOnly = key.startsWith("clause:") && edge.kind !== "CONFIRMED" && trail.length === 1;
            if (!lawReferenceOnly && previous?.kind !== "DIRECT_IMPACT" &&
                !previous?.evidence.some(value => value.startsWith("参照経路"))) {
              result.set(entry.segment.segment_id, { changeId: change.id, documentId: docId, version: entry.doc.document_version,
                segmentId: entry.segment.segment_id, kind: scope === "MATCH" ? "INDIRECT_IMPACT" : "HUMAN_REVIEW_REQUIRED",
                applicability: scope, evidence: ["参照経路 " + [...trail, next].reverse().map(item => item.replace(/^doc:/, "")).join(" → "),
                  edge.kind === "CONFIRMED" ? "担当者による確認済み依存" : "明示参照"],
                scores: previous?.scores ?? { bm25: 0, vector: 0, rrf: 0 } });
            }
            if (lawReferenceOnly) continue;
          }
          if (queue.length < 100 && !explored.has(next)) queue.push({ key: next, trail: [...trail, next] });
        }
      }
    }
    impacts.push(...result.values());
  }
  const graphKey = sha(canonical(registered));
  const impacted = new Set(corpus.stats.invalidatedDocuments);
  if (cache?.graphKey && graphKey !== cache.graphKey) {
    for (const edge of registered) for (const node of [edge.from, edge.to])
      if (node.kind === "document") impacted.add(node.id);
  }
  const stale = [...impacted].map(docId => ({ key: "doc:" + docId, depth: 0 }));
  for (let i = 0; i < stale.length && i < 500; i++) {
    const { key, depth } = stale[i];
    if (depth >= 3) continue;
    for (const edge of incoming.get(key) ?? []) if (edge.from.kind === "document" && !impacted.has(edge.from.id)) {
      impacted.add(edge.from.id);
      stale.push({ key: dependencyKey(edge.from), depth: depth + 1 });
    }
  }
  corpus.stats.invalidatedDocuments = [...impacted];
  const run: Run = { id, beforeVersion: before.version_id, afterVersion: after.version_id, changes, impacts, asOf,
    corpus: documents.map(doc => ({ documentId: doc.document_id, version: doc.document_version })), cycles: [...cycles],
    dependencies: [...dependencyMap.values()], indexStats: corpus.stats };
  if (cache && queryKey) {
    cache.queryKey = queryKey;
    cache.graphKey = graphKey;
    cache.lastRun = structuredClone(run);
  }
  return run;
}

/** Shared raw lexical ranks. Consumers apply their own candidate budget and evidence policy. */
export function lexicalIndex(documents: DocumentVersion[], cache?: DifferentialCache, scope = "lexical") {
  const corpus = indexCorpus(documents, cache?.forScope(scope));
  return {
    stats: corpus.stats,
    candidates: (before: Regulation, after: Regulation, change: Change) => rank(corpus, before, after, change)
      .map(({ entry, ref, quote, bm25, vector }) => ({ document: entry.doc, segment: entry.segment, ref, quote, bm25, vector })),
    withDependencies: (before: Regulation, after: Regulation, day: string, id: string, dependencies?: Dependency[]) =>
      analyzeCorpus(before, after, documents, day, id, corpus, { dependencies, graph: true }),
  };
}
