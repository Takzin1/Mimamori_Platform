import { z } from "zod";
import { egovLawId, ingest, listEgovRevisions, metadataSchema, mhlwPdfUrl } from "./ingestion";
import { canonical, id, RegError, scopeSchema, sha, type Regulation, type Workspace } from "./model";

export const watchSource = z.discriminatedUnion("source", [
  z.object({ source: z.literal("egov"), lawId: egovLawId, scope: scopeSchema }).strict(),
  z.object({ source: z.enum(["mhlw", "fee"]), meta: metadataSchema }).strict(),
]);
export type Watch = z.infer<typeof watchSource> & { id: string; registeredAt: string };
export const watchId = id;
export interface Observation {
  watchId: string;
  checkedAt: string;
  nextCheckAt: string;
  status: "CHANGED" | "UNCHANGED" | "ERROR";
  error: string | null;
  attempts: number;
  revisions: string[];
  durationMs: number;
  analysisPairs?: { before: string; after: string }[];
}

export function registerWatch(state: Workspace, input: z.infer<typeof watchSource>, now: string) {
  if (input.source === "egov" && input.scope.jurisdiction !== "全国") throw new RegError(400, "EGOV_NATIONAL_SCOPE_REQUIRED");
  if (input.source !== "egov") mhlwPdfUrl(input.meta.source_url);
  const suffix = sha(canonical(input.source === "egov" ? [input.source, input.lawId] :
    [input.source, input.meta.document_id, input.meta.source_url])).slice(0, 24);
  const key = "watch-" + suffix;
  const watches = state.watches ??= [];
  if (watches.some(item => item.id === key)) throw new RegError(409, "WATCH_EXISTS");
  if (watches.length >= 30) throw new RegError(422, "WATCH_LIMIT");
  watches.push({ ...input, id: key, registeredAt: now });
  return { watchId: key, source: input.source };
}

export function watchView(state: Workspace, now: string) {
  return (state.watches ?? []).map(watch => {
    const recent = state.observations?.filter(check => check.watchId === watch.id) ?? [];
    const last = recent.at(-1);
    const success = recent.findLast(check => check.status !== "ERROR");
    const age = Date.parse(now) - Date.parse(success?.checkedAt ?? watch.registeredAt);
    return { ...watch, last: last ?? null, lastSuccessAt: success?.checkedAt ?? null,
      pendingAnalysis: recent.filter(item => item.status === "CHANGED").slice(-6).flatMap(item => item.analysisPairs ?? []),
      due: !last || Date.parse(last.nextCheckAt) <= Date.parse(now), delayed: age > 24 * 60 * 60_000 };
  });
}

export async function pollWatch(state: Workspace, key: string, now: string, transport: typeof fetch = fetch) {
  const watch = state.watches?.find(item => item.id === key);
  if (!watch) throw new RegError(404, "NOT_FOUND");
  const observations = state.observations ??= [];
  const previous = observations.findLast(item => item.watchId === key);
  if (previous && Date.parse(previous.nextCheckAt) > Date.parse(now)) throw new RegError(409, "WATCH_NOT_DUE");
  const started = performance.now();
  let revisions: Regulation[] = [];
  let failure: string | null = null;
  try {
    if (watch.source === "egov") {
      const history = await listEgovRevisions(watch.lawId, transport);
      const selected = [
        history.revisions.find(item => item.current_revision_status === "CurrentEnforced"),
        history.revisions.find(item => item.current_revision_status === "UnEnforced"),
      ].filter((item): item is typeof history.revisions[number] => !!item);
      if (!selected.length) throw new RegError(502, "NO_OFFICIAL_CURRENT_OR_PLANNED_REVISION");
      // Stage both immutable revisions before publishing any.
      for (const item of selected) {
        const stored = state.regulations.find(reg => reg.version_id === item.law_revision_id);
        if (stored && (!item.updated || !(Date.parse(item.updated) > Date.parse(stored.retrieved_at)))) continue;
        const current = await ingest({ adapter: "egov", revision: item.law_revision_id, scope: watch.scope }, now, transport);
        if (stored && current.content_hash !== stored.content_hash)
          throw new RegError(409, "EXISTING_REVISION_CONTENT_CHANGED");
        if (!stored) revisions.push(current);
      }
    } else {
      const incoming = await ingest({ adapter: watch.source, meta: watch.meta }, now, transport);
      if (!state.regulations.some(reg => reg.document_id === incoming.document_id && reg.source === incoming.source &&
          reg.content_hash === incoming.content_hash)) {
        // A change in bytes does not establish a new legal date or a scope determination.
        incoming.effective_date = incoming.publication_date = incoming.promulgation_date = null;
        incoming.version_id = "pdf-" + sha(canonical([incoming.source, incoming.document_id, incoming.content_hash])).slice(0, 40);
        revisions.push(incoming);
      }
    }
  } catch (error) {
    if (!(error instanceof RegError)) throw error;
    revisions = [];
    failure = error.code;
  }
  const pairs: { before: string; after: string }[] = [];
  for (const item of revisions) {
    const predecessor = state.regulations.filter(reg => reg.document_id === item.document_id && reg.source === item.source &&
      (!item.effective_date || !reg.effective_date || reg.effective_date < item.effective_date))
      .sort((a, b) => (b.effective_date ?? b.retrieved_at).localeCompare(a.effective_date ?? a.retrieved_at))[0];
    if (predecessor) pairs.push({ before: predecessor.version_id, after: item.version_id });
    state.regulations.push({ ...item, registered_at: now });
  }
  const attempts = failure ? (previous?.status === "ERROR" ? previous.attempts + 1 : 1) : 0;
  const minutes = failure ? Math.min(240, 15 * 2 ** Math.min(4, attempts - 1)) : 12 * 60;
  const observation: Observation = {
    watchId: key, checkedAt: now, nextCheckAt: new Date(Date.parse(now) + minutes * 60_000).toISOString(),
    status: failure ? "ERROR" : revisions.length ? "CHANGED" : "UNCHANGED", error: failure, attempts,
    revisions: revisions.map(item => item.version_id), durationMs: performance.now() - started, ...(pairs.length ? { analysisPairs: pairs } : {}),
  };
  observations.push(observation);
  return observation;
}
