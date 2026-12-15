import { operationCost, priceCard } from "@/lib/regulatory/cost";
import { INDEX_MODEL } from "@/lib/regulatory/analysis";
import { indexScope, restoreIndex, WarmIndex, type IndexDocument } from "@/lib/regulatory/persistent-index";
import type { NextApiRequest, NextApiResponse } from "next";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { canView, editor, requireDocument, scopedWorkspace } from "@/lib/regulatory/access";
import { issueDownload, verifyDownload } from "@/lib/regulatory/download";
import { seedDemo, seedWorkspaceDemo } from "@/lib/regulatory/demo";
import { egovLawId, listEgovRevisions } from "@/lib/regulatory/ingestion";
import { emptyWorkspace, id, isoDate, jstToday, RegError, latest, type Workspace } from "@/lib/regulatory/model";
import { auditEvent, commandSchema, execute, must, verifyAudit,
  type Actor, type AuditEvent, type Command } from "@/lib/regulatory/workflow";
import { analysisJobView } from "@/lib/regulatory/jobs";
import { candidateDecision, type RecordedDecision } from "@/lib/regulatory/queue";
import { candidateDetail } from "@/lib/regulatory/workspace-v4";
import { watchView } from "@/lib/regulatory/monitor";
import { regulatoryTwin } from "@/lib/regulatory/twin";
import { simulate } from "@/lib/regulatory/simulation";
import { reviewEvent } from "@/lib/regulatory/telemetry";
import { timeline } from "@/lib/regulatory/temporal";
import { inspectProposal } from "@/lib/regulatory/verification";
import { auditCsv, auditMetadata, maskContact, workspaceView } from "@/lib/regulatory/views";

export const config = { maxDuration: 60, api: { bodyParser: { sizeLimit: "3mb" }, responseLimit: false } };

const readSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("view"), runId: id.optional() }).strict(),
  z.object({ action: z.literal("candidate_detail"), runId: id, candidateId: id }).strict(),
  candidateDecision,
  z.object({ action: z.literal("monitor_view") }).strict(),
  z.object({ action: z.literal("analysis_jobs") }).strict(),
  reviewEvent,
  z.object({ action: z.literal("review_metrics") }).strict(),
  z.object({ action: z.literal("review_export"), format: z.enum(["json","csv"]) }).strict(),
  z.object({ action: z.literal("timeline"), validOn: isoDate.optional(),
    knownAt: z.iso.datetime({ offset: true }).optional() }).strict(),
  z.object({ action: z.enum(["simulate", "twin"]), pairs: z.array(z.object({ before: id, after: id }).strict()).min(1).max(5),
    validOn: isoDate.optional(), knownAt: z.iso.datetime({ offset: true }).optional() }).strict(),
  z.object({ action: z.literal("verify"), proposalId: id }).strict(),
  z.object({ action: z.literal("egov_revisions"), lawId: egovLawId }).strict(),
  z.object({ action: z.literal("audit"), format: z.enum(["json", "csv"]) }).strict(),
  z.object({ action: z.literal("output"), proposalId: id }).strict(),
  z.object({ action: z.literal("download_link"), proposalId: id }).strict(),
  z.object({ action: z.literal("signed_download") }).strict(),
  z.object({ action: z.literal("source"), versionId: id }).strict(),
  z.object({ action: z.literal("demo_start"), scenario: z.literal("workspace").optional() }).strict(),
]);

interface Snapshot {
  state: Workspace;
  revision: number;
  head: string | null;
}
interface Store {
  actor: Actor;
  read(): Promise<Snapshot>;
  commit(snapshot: Snapshot, state: Workspace, evt: AuditEvent): Promise<boolean>;
  loadIndex?(): Promise<unknown>;
  saveIndex?(documents: IndexDocument[]): Promise<void>;
  events(revision: number): Promise<AuditEvent[]>;
  reviewDecisions(runId: string): Promise<RecordedDecision[]>;
  decide(snapshot: Snapshot, event: AuditEvent, expected: number): Promise<boolean>;
}

interface DemoSession extends Snapshot {
  events: AuditEvent[];
  expires: number;
  review: Map<string, RecordedDecision>;
}
const demoSessions = new Map<string, DemoSession>();
const demoActor: Actor = { id: "demo-reviewer", role: "reviewer" };
const demoLimit = 64;
const warmIndex = new WarmIndex();
const demoTtl = 30 * 60 * 1000;

function demoStore(token: string): Store {
  const session = demoSessions.get(token);
  if (!session || Date.now() >= session.expires) throw new RegError(401, "DEMO_EXPIRED");
  return {
    actor: demoActor,
    async read() { return { state: session.state, revision: session.revision, head: session.head }; },
    async commit(snapshot, state, evt) {
      if (session.revision !== snapshot.revision) return false;
      if (session.revision >= 100) throw new RegError(422, "WORKSPACE_QUOTA");
      session.state = state;
      session.revision++;
      session.head = evt.event_hash;
      session.events.push(evt);
      return true;
    },
    async events(revision) { return session.events.slice(0, revision); },
    async reviewDecisions(runId) {
      return [...session.review.entries()].filter(([key]) => key.startsWith(runId + ":")).map(([, row]) => row);
    },
    async decide(snapshot, event, expected) {
      if (snapshot.revision !== session.revision || session.revision >= 100) return false;
      const { runId, candidateId, decision } = candidateDecision.parse({ action: "candidate_decide", ...event.detail, expectedRevision: expected });
      const key = runId + ":" + candidateId;
      if ((session.review.get(key)?.revision ?? 0) !== expected) return false;
      session.review.set(key, { candidateId, decision, revision: ++session.revision, at: event.timestamp });
      session.events.push(event);
      session.head = event.event_hash;
      return true;
    },
  };
}

async function productionStore(org: string, token: string, project: boolean): Promise<Store> {
  const { data: auth, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !auth.user) throw new RegError(401, "AUTH_REQUIRED");
  const userId = auth.user.id;
  async function admission() {
    const { data, error } = await supabaseAdmin.rpc("regulatory_read_v2", { p_org: org, p_actor: userId, p_project: project });
    if (error?.code === "42501") throw new RegError(403, "ORG_MEMBERSHIP_REQUIRED");
    if (error || !data) throw new RegError(503, "STORAGE_UNAVAILABLE");
    if (data.limited) throw new RegError(429, "RATE_LIMITED");
    if (!["viewer", "staff", "editor", "reviewer"].includes(data.role) || !data.grants)
      throw new RegError(403, "ORG_MEMBERSHIP_REQUIRED");
    return data;
  }
  const admitted = await admission();
  let firstRead = true;
  return {
    actor: { id: userId, role: admitted.role, grants: admitted.grants, tenant: org },
    async read() {
      const data = firstRead ? admitted : await admission();
      firstRead = false;
      return data.snapshot ?? { state: emptyWorkspace(), revision: 0, head: null };
    },
    async commit(snapshot, state, evt) {
      const { data, error } = await supabaseAdmin.rpc("regulatory_commit_v2", {
        p_org: org, p_actor: userId, p_revision: snapshot.revision, p_state: state, p_event: evt,
      });
      if (error?.message === "regulatory_quota") throw new RegError(422, "WORKSPACE_QUOTA");
      if (error?.code === "42501") throw new RegError(403, "ORG_MEMBERSHIP_REQUIRED");
      if (error || typeof data !== "boolean") throw new RegError(503, "STORAGE_UNAVAILABLE");
      return data;
    },
    async loadIndex() {
      const { data, error } = await supabaseAdmin.rpc("regulatory_index_load_v3", { p_org: org, p_actor: userId, p_model: INDEX_MODEL });
      return error ? null : data;
    },
    async saveIndex(documents) {
      // Keep each RPC below the API payload cap while preserving document atomicity.
      let batch: IndexDocument[] = [];
      let bytes = 0;
      async function save() {
        if (batch.length) await supabaseAdmin.rpc("regulatory_index_save_v3",
          { p_org: org, p_actor: userId, p_payload: batch });
      }
      for (const doc of documents) {
        const size = Buffer.byteLength(JSON.stringify(doc));
        if (size > 1_400_000) continue;
        if (bytes + size > 2_500_000 || batch.length >= 25) { await save(); batch = []; bytes = 0; }
        batch.push(doc); bytes += size;
      }
      await save();
    },
    async reviewDecisions(runId) {
      const { data, error } = await supabaseAdmin.rpc("regulatory_queue_read_v4", { p_org: org, p_actor: userId, p_run: runId });
      if (error || !Array.isArray(data)) throw new RegError(503, "STORAGE_UNAVAILABLE");
      return data;
    },
    async decide(snapshot, event, expected) {
      const { data, error } = await supabaseAdmin.rpc("regulatory_queue_decide_v4", {
        p_org: org, p_actor: userId, p_revision: snapshot.revision, p_decision_revision: expected, p_event: event,
      });
      if (error?.code === "42501") throw new RegError(403, "DOCUMENT_PERMISSION_REQUIRED");
      if (error || typeof data !== "boolean") throw new RegError(503, "STORAGE_UNAVAILABLE");
      return data;
    },
    async events(revision) {
      const events: AuditEvent[] = [];
      for (let offset = 0; offset < revision; offset += 100) {
        const { data, error } = await supabaseAdmin.rpc("regulatory_audit_v2",
          { p_org: org, p_actor: userId, p_revision: revision, p_offset: offset });
        if (error?.code === "42501") throw new RegError(403, "REVIEWER_REQUIRED");
        if (error) throw new RegError(503, "STORAGE_UNAVAILABLE");
        for (const row of data) {
          if (row.revision !== events.length + 1) throw new RegError(409, "AUDIT_CHAIN_INVALID");
          events.push(row.event);
        }
      }
      if (events.length !== revision) throw new RegError(409, "AUDIT_CHAIN_INVALID");
      return events;
    },
  };
}

async function mutate(store: Store, snapshot: Snapshot, command: Command, now: string) {
  if (Buffer.byteLength(JSON.stringify(snapshot.state)) > 22_000_000) throw new RegError(422, "WORKSPACE_QUOTA");
  const state = structuredClone(snapshot.state);
  try {
    const queued = command.action === "analysis_job_run" ?
      state.analysisJobs?.find(job => job.id === command.jobId && job.actorId === store.actor.id) : undefined;
    const engine = command.action === "analyze" ? command.engine : queued?.input.engine;
    const indexStarted = performance.now();
    const docs = engine ? latest(state).filter(doc => canView(store.actor, doc.document_id)) : [];
    const segmentCount = docs.reduce((sum, doc) => sum + doc.segments.length, 0);
    const historical = command.action === "analyze" ? command.knownAt : queued?.input.knownAt;
    const useWarm = engine === "recovery" && !!store.actor.tenant && !historical;
    const scope = indexScope(store.actor.tenant ?? "synthetic", store.actor.id, store.actor.grants ?? {});
    const warmed = useWarm && segmentCount >= 400 ? warmIndex.read(scope) : undefined;
    const pilotRestore = process.env.REGULATORY_PERSISTENT_RESTORE === "true";
    const loadPersisted = !warmed && !!store.loadIndex &&
      (engine === "evidence" || (useWarm && pilotRestore && segmentCount >= 1000));
    const loadStarted = performance.now();
    const loaded = loadPersisted ? await store.loadIndex!() : [];
    const loadMs = performance.now() - loadStarted;
    const index = engine ? warmed ?? restoreIndex(loaded, docs, scope) : undefined;
    if (index && engine === "recovery") index.persist = useWarm && pilotRestore && segmentCount >= 1000;
    const indexSetupMs = performance.now() - indexStarted;
    if (command.action === "propose" || command.action === "apply" || (command.action === "review" && command.decision === "approve")) {
      const proposal = command.action !== "propose" ? state.proposals.find(item => item.patch.proposal_id === command.proposalId) : undefined;
      const run = state.runs.find(item => item.id === (command.action === "propose" ? command.runId : proposal?.runId));
      const item = run?.recovery?.candidates.find(row => row.changeId === (command.action === "propose" ? command.changeId : proposal?.changeId) &&
        row.segmentId === (command.action === "propose" ? command.segmentId : proposal?.patch.segment_id));
      if (item && canView(store.actor, item.documentId) && (await store.reviewDecisions(run!.id)).some(row => row.candidateId === item.id && row.decision !== "CONFIRMED"))
        throw new RegError(409, "CANDIDATE_DECISION_BLOCKS_REWRITE");
    }
    const detail = await execute(state, store.actor, command, now, jstToday(), fetch, index);
    if (Buffer.byteLength(JSON.stringify(state)) > 22_000_000) throw new RegError(422, "WORKSPACE_QUOTA");
    if (engine || command.action === "propose") {
      const indexing = detail.indexing as { embedded?: number; reused?: number } | undefined;
      const assessment = detail.assessment as { model: string; inputTokens: number | null; outputTokens: number | null } | null;
      let pricing;
      try { pricing = priceCard.safeParse(JSON.parse(process.env.REGULATORY_PRICE_CARD_JSON ?? "null")).data; } catch {}
      detail.cost = operationCost({ model: assessment?.model ?? null, inputTokens: assessment?.inputTokens ?? null,
        outputTokens: assessment?.outputTokens ?? null, llmCalls: Number(!!assessment), embeddings: indexing?.embedded ?? 0,
        reused: indexing?.reused ?? 0, dbReads: store.actor.tenant ? 1 + Number(loadPersisted) : 0,
        elapsedMs: performance.now() - indexStarted, storageBytes: null }, pricing);
    }
    if (index) detail.indexAccess = { source: index.state, dbReads: Number(loadPersisted), loadMs, setupMs: indexSetupMs };
    const event = auditEvent(store.actor, command.action, now, detail, snapshot.head);
    if (!await store.commit(snapshot, state, event)) throw new RegError(409, "CONCURRENT_UPDATE_RETRY");
    if (index && useWarm && segmentCount >= 400) warmIndex.publish(index, snapshot.revision + 1);
    if (index?.snapshot?.length) await store.saveIndex?.(index.snapshot).catch(() => {});
    return detail;
  } catch (error) {
    // Failed authorized operations retain a code and execution ID without copying input into logs.
    if (error instanceof RegError && error.status !== 403 && error.code !== "STORAGE_UNAVAILABLE") {
      try {
        const current = await store.read();
        const event = auditEvent(store.actor, "command.error", now, {
          action: command.action, code: error.code,
          ...(command.action === "propose" && command.assist ? { provider: command.assist, model: process.env.REGULATORY_BEDROCK_MODEL_ID ?? null } : {}),
        }, current.head);
        await store.commit(current, current.state, event);
      } catch {
        // The original error is authoritative when storage or the quota prevents audit writes.
      }
    }
    throw error;
  }
}

function download(res: NextApiResponse, name: string, type: string, content: Buffer | string) {
  res.setHeader("Content-Disposition", 'attachment; filename="' + name + '"');
  res.setHeader("Content-Type", type);
  return res.status(200).send(content);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  }
  if (!req.headers["content-type"]?.startsWith("application/json"))
    return res.status(415).json({ error: "JSON_REQUIRED" });
  try {
    const now = new Date().toISOString();
    const read = readSchema.safeParse(req.body);
    if (read.success && read.data.action === "demo_start") {
      if (process.env.REGULATORY_DEMO !== "true") throw new RegError(404, "DEMO_DISABLED");
      for (const [key, session] of demoSessions) {
        if (Date.now() >= session.expires) demoSessions.delete(key);
      }
      if (demoSessions.size >= demoLimit) throw new RegError(429, "DEMO_LIMIT");
      const key = randomBytes(32).toString("base64url");
      const state = await (read.data.scenario === "workspace" ? seedWorkspaceDemo(now) : seedDemo(now));
      if (demoSessions.size >= demoLimit) throw new RegError(429, "DEMO_LIMIT");
      const event = auditEvent(demoActor, "demo.start", now, {
        synthetic: true, regulations: state.regulations.map(reg => ({ version: reg.version_id, hash: reg.content_hash })),
        documents: state.documents.map(doc => ({ version: doc.document_version, hash: doc.content_hash })),
      }, null);
      demoSessions.set(key, { state, revision: 1, events: [event], review: new Map(), head: event.event_hash, expires: Date.now() + demoTtl });
      return res.status(200).json({ token: key });
    }

    const auth = z.string().max(8200).regex(/^Bearer [A-Za-z0-9_.-]+$/).safeParse(req.headers.authorization);
    if (!auth.success) throw new RegError(401, "AUTH_REQUIRED");
    const token = auth.data.slice(7);
    const demo = req.headers["x-regulatory-demo"] === "1";
    if (demo && (process.env.REGULATORY_DEMO !== "true" || token.length !== 43))
      throw new RegError(401, "DEMO_EXPIRED");
    const org = id.safeParse(req.headers["x-regulatory-org"]);
    if (!demo && !org.success) throw new RegError(400, "ORG_REQUIRED");
    const store = demo ? demoStore(token) : await productionStore(org.data!, token, read.success);
    const snapshot = await store.read();

    if (!read.success) {
      const command = commandSchema.safeParse(req.body);
      if (!command.success) throw new RegError(400, "INVALID_INPUT");
      if (demo && (command.data.action === "ingest" || command.data.action === "upload" ||
        command.data.action === "temporal_record" || command.data.action === "dependency" ||
          command.data.action === "monitor_register" || command.data.action === "monitor_poll"))
        throw new RegError(403, "DEMO_SYNTHETIC_ONLY");
      if (demo && command.data.action === "review" && (command.data.decision === "edit" ||
        !["デモ確認", "デモ保留", "デモ却下"].includes(command.data.reason)))
        throw new RegError(403, "DEMO_SYNTHETIC_ONLY");
      if (demo && command.data.action === "rollback" && command.data.reason !== "デモ取消")
        throw new RegError(403, "DEMO_SYNTHETIC_ONLY");
      const detail = await mutate(store, snapshot, command.data, now);
      return res.status(detail.status === "CONFLICT" ? 409 : 200).json(detail);
    }

    switch (read.data.action) {
      case "review_export": {
        if (demo || process.env.REGULATORY_REVIEW_METRICS !== "true") throw new RegError(404, "METRICS_DISABLED");
        const { data, error } = await supabaseAdmin.rpc("regulatory_review_export_v4", { p_org: org.data!, p_actor: store.actor.id });
        if (error || !Array.isArray(data)) throw new RegError(503, "STORAGE_UNAVAILABLE");
        const format = read.data.format;
        return download(res, "review-metrics." + format, format === "json" ? "application/json" : "text/csv; charset=utf-8",
          format === "json" ? JSON.stringify(data) :
            "category,samples,active_ms,candidates\r\n" + data.map(row =>
              [row.category, Number(row.samples), Number(row.activeMs), Number(row.candidates)].join(",")).join("\r\n"));
      }
      case "review_event":
      case "review_metrics": {
        if (demo || process.env.REGULATORY_REVIEW_METRICS !== "true")
          throw new RegError(404, "METRICS_DISABLED");
        const { data, error } = await supabaseAdmin.rpc("regulatory_review_metrics_v3", {
          p_org: org.data!, p_actor: store.actor.id, p_event: read.data.action === "review_event" ? read.data : null,
        });
        if (error?.code === "42501") throw new RegError(403, "ORG_MEMBERSHIP_REQUIRED");
        if (error || !data) throw new RegError(503, "STORAGE_UNAVAILABLE");
        return res.status(200).json(data);
      }
      case "candidate_detail":
        return res.status(200).json(candidateDetail(snapshot.state, store.actor, read.data.runId, read.data.candidateId));
      case "candidate_decide": {
        const { runId, candidateId, expectedRevision, decision } = read.data;
        const candidate = must(scopedWorkspace(snapshot.state, store.actor).runs.find(run => run.id === runId)
          ?.recovery?.candidates.find(row => row.id === candidateId));
        if (store.actor.role === "viewer") throw new RegError(403, "DOCUMENT_PERMISSION_REQUIRED");
        requireDocument(store.actor, candidate.documentId, store.actor.role === "reviewer" ? "approve" : "edit");
        if (latest(snapshot.state).find(doc => doc.document_id === candidate.documentId)?.document_version !== candidate.version)
          throw new RegError(409, "DOCUMENT_VERSION_CONFLICT");
        const event = auditEvent(store.actor, "candidate_decide", now, { runId, candidateId, decision }, snapshot.head);
        if (!await store.decide(snapshot, event, expectedRevision)) throw new RegError(409, "CONCURRENT_UPDATE_RETRY");
        return res.status(200).json({ candidateId, decision, revision: snapshot.revision + 1, at: now });
      }
      case "view": {
        const view = workspaceView(snapshot.state, store.actor, read.data.runId);
        const reviewDecisions = view.run?.recovery ? await store.reviewDecisions(view.run.id) : [];
        return res.status(200).json({ ...view, reviewDecisions,
          sourceMonitor: store.actor.role === "reviewer" ? watchView(snapshot.state, now).map(item =>
            ({ checkedAt: item.last?.checkedAt ?? null, status: item.last?.status ?? null })) : [],
          metricsEnabled: !demo && process.env.REGULATORY_REVIEW_METRICS === "true",
          bedrockEnabled: !demo && editor(store.actor) && Boolean(process.env.REGULATORY_BEDROCK_MODEL_ID) });
      }
      case "analysis_jobs":
        return res.status(200).json(analysisJobView(snapshot.state, store.actor, now));
      case "monitor_view":
        if (demo || store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        return res.status(200).json(watchView(snapshot.state, now));
      case "timeline": {
        const knownAt = read.data.knownAt ?? now;
        if (Date.parse(knownAt) > Date.parse(now)) throw new RegError(422, "VERSION_NOT_OBSERVED_AS_OF");
        return res.status(200).json(timeline(snapshot.state, read.data.validOn ?? jstToday(), knownAt, !read.data.knownAt));
      }
      case "simulate":
      case "twin":
        return res.status(200).json((read.data.action === "twin" ? regulatoryTwin : simulate)(snapshot.state, store.actor, read.data.pairs, read.data.validOn ?? jstToday(),
          read.data.knownAt ?? now, now, Boolean(read.data.knownAt)));
      case "verify": {
        const proposalId = read.data.proposalId;
        const proposal = must(snapshot.state.proposals.find(item => item.patch.proposal_id === proposalId));
        requireDocument(store.actor, proposal.patch.document_id, "view");
        return res.status(200).json(await inspectProposal(snapshot.state, proposal, jstToday(), now));
      }
      case "egov_revisions":
        if (demo || store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        return res.status(200).json(await listEgovRevisions(read.data.lawId));
      case "audit": {
        if (store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        const events = await store.events(snapshot.revision);
        if (!verifyAudit(events, snapshot.head)) throw new RegError(409, "AUDIT_CHAIN_INVALID");
        const exported = demo ? events : events.map(auditMetadata);
        if (read.data.format === "csv") return download(res, "regulatory-audit.csv", "text/csv; charset=utf-8", auditCsv(exported));
        return download(res, "regulatory-audit.json", "application/json; charset=utf-8",
          JSON.stringify({ verified: true, projected: !demo, head: snapshot.head, events: exported }, null, 2));
      }
      case "source": {
        if (store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        const version = read.data.versionId;
        const source = must(snapshot.state.regulations.find(reg => reg.version_id === version));
        return download(res, "source-" + version + ".bin", "application/octet-stream",
          Buffer.from(source.raw_content, source.raw_encoding));
      }
      case "download_link":
      case "signed_download":
      case "output": {
        if (store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        const secret = process.env.REGULATORY_DOWNLOAD_SECRET ?? "";
        const operation = read.data.action;
        if (demo && operation !== "output") throw new RegError(403, "DEMO_SYNTHETIC_ONLY");
        const ticket = operation === "signed_download"
          ? verifyDownload(secret, typeof req.query.ticket === "string" ? req.query.ticket : "", org.data!, store.actor.id, Date.now())
          : null;
        const proposalId = read.data.action === "signed_download" ? ticket!.proposalId : read.data.proposalId;
        const item = must(snapshot.state.proposals.find(proposal => proposal.patch.proposal_id === proposalId));
        requireDocument(store.actor, item.patch.document_id, "approve");
        const doc = must(snapshot.state.documents.find(value => value.document_version === item.patch.document_version));
        if (doc.format === "pdf") {
          if (operation !== "output") throw new RegError(422, "PDF_ANNOTATION_ONLY");
          const segment = must(doc.segments.find(value => value.segment_id === item.patch.segment_id));
          return download(res, "pdf-review.json", "application/json; charset=utf-8", JSON.stringify({
            status: item.status, page: segment.page_number, offset: segment.source_offset,
            patch: { ...item.patch, original_text: maskContact(item.patch.original_text),
              proposed_text: maskContact(item.patch.proposed_text) },
          }, null, 2));
        }
        if (item.status !== "VERIFIED") throw new RegError(409, "VERIFIED_OUTPUT_REQUIRED");
        const output = must(snapshot.state.documents.find(value => value.document_version === item.appliedVersion));
        if (ticket && ticket.contentHash !== output.content_hash) throw new RegError(403, "DOWNLOAD_TICKET_INVALID");
        if (operation === "download_link") {
          const issued = issueDownload(secret, { org: org.data!, actor: store.actor.id, proposalId, contentHash: output.content_hash }, Date.now());
          return res.status(200).json({ url: "/api/regulatory?ticket=" + issued.ticket, expiresAt: issued.expiresAt,
            method: "POST", body: { action: "signed_download" } });
        }
        return download(res, "revised-" + output.document_id + "." + output.format, "application/octet-stream",
          Buffer.from(output.raw, "base64"));
      }
      default:
        throw new RegError(400, "INVALID_INPUT");
    }
  } catch (error) {
    if (error instanceof RegError) {
      if (error.status === 429) res.setHeader("Retry-After", "60");
      return res.status(error.status).json({ error: error.code });
    }
    if (error instanceof z.ZodError) return res.status(422).json({ error: "PROPOSAL_VALIDATION_FAILED" });
    return res.status(500).json({ error: "REGULATORY_INTERNAL_ERROR" });
  }
}
