import { z } from "zod";
import { canView } from "./access";
import { canonical, id, isoDate, latest, RegError, sha, type Workspace } from "./model";
import type { Actor } from "./workflow";

export const analysisInput = z.object({
  before: id, after: id, engine: z.enum(["evidence", "recovery"]).optional(), validOn: isoDate.optional(),
  knownAt: z.iso.datetime({ offset: true }).optional(),
}).strict();
export type AnalysisInput = z.infer<typeof analysisInput>;
export interface AnalysisJob {
  id: string;
  actorId: string;
  fingerprint: string;
  queuedAt: string;
  input: AnalysisInput;
}
export interface JobAttempt {
  jobId: string;
  time: string;
  status: "DONE" | "RETRY" | "FAILED" | "STALE";
  runId: string | null;
  retryAt: string | null;
  code: string | null;
  attempt: number;
}

function fingerprint(state: Workspace, actor: Actor, input: AnalysisInput) {
  return sha(canonical([actor.tenant, actor.id, actor.grants, input,
    latest(state).filter(doc => canView(actor, doc.document_id)).map(doc => [doc.document_id, doc.document_version]),
    state.regulations.map(reg => reg.version_id), state.temporalRecords, state.dependencies]));
}

export function queueAnalysis(state: Workspace, actor: Actor, input: AnalysisInput, now: string, today: string) {
  const normalized = { ...input, validOn: input.validOn ?? today };
  if (input.before === input.after || ![input.before, input.after].every(
    version => state.regulations.some(reg => reg.version_id === version))) throw new RegError(400, "VERSION_PAIR_REQUIRED");
  if (input.knownAt && Date.parse(input.knownAt) > Date.parse(now)) throw new RegError(422, "VERSION_NOT_OBSERVED_AS_OF");
  const digest = fingerprint(state, actor, normalized);
  const jobId = "job-" + digest.slice(0, 40);
  const queue = state.analysisJobs ??= [];
  if (queue.some(job => job.id === jobId)) throw new RegError(409, "ANALYSIS_ALREADY_QUEUED");
  if (queue.length >= 1000) throw new RegError(422, "JOB_LIMIT");
  queue.push({ id: jobId, actorId: actor.id, queuedAt: now, input: normalized, fingerprint: digest });
  return { jobId, status: "QUEUED" };
}

export async function runAnalysisJob(state: Workspace, actor: Actor, jobId: string, now: string,
  analyze: (input: AnalysisInput) => Promise<string>) {
  const job = state.analysisJobs?.find(job => job.id === jobId && job.actorId === actor.id);
  if (!job) throw new RegError(404, "NOT_FOUND");
  const attempts = state.jobAttempts ??= [];
  const last = attempts.findLast(attempt => attempt.jobId === jobId);
  if (last && (last.status !== "RETRY" || (last.retryAt && Date.parse(now) < Date.parse(last.retryAt))))
    throw new RegError(409, "ANALYSIS_JOB_NOT_DUE");
  const attempt: JobAttempt = { jobId, time: now, attempt: (last?.attempt ?? 0) + 1,
    status: "DONE", runId: null, retryAt: null, code: null };
  if (job.fingerprint !== fingerprint(state, actor, job.input)) {
    attempt.status = "STALE";
    attempt.code = "ANALYSIS_INPUT_CHANGED";
  } else {
    try {
      attempt.runId = await analyze(job.input);
    } catch (error) {
      const temporary = !(error instanceof RegError) || error.status >= 500;
      attempt.code = error instanceof RegError ? error.code : "ANALYSIS_EXECUTION_FAILED";
      attempt.status = temporary && attempt.attempt < 4 ? "RETRY" : "FAILED";
      if (attempt.status === "RETRY")
        attempt.retryAt = new Date(Date.parse(now) + (2 ** (attempt.attempt - 1)) * 60_000).toISOString();
    }
  }
  attempts.push(attempt);
  return attempt;
}

export function analysisJobView(state: Workspace, actor: Actor, now: string) {
  return (state.analysisJobs ?? []).filter(job => job.actorId === actor.id).map(job => {
    const latestAttempt = state.jobAttempts?.findLast(attempt => attempt.jobId === job.id);
    return { id: job.id, queuedAt: job.queuedAt, input: job.input, latestAttempt: latestAttempt ?? null,
      due: !latestAttempt || (latestAttempt.status === "RETRY" && Date.parse(latestAttempt.retryAt!) <= Date.parse(now)) };
  });
}
