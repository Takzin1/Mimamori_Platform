import type { NextApiRequest, NextApiResponse } from "next";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { seedDemo } from "@/lib/regulatory/demo";
import { egovLawId, listEgovRevisions } from "@/lib/regulatory/ingestion";
import { emptyWorkspace, id, jstToday, RegError, type Workspace } from "@/lib/regulatory/model";
import { auditEvent, commandSchema, execute, must, verifyAudit,
  type Actor, type AuditEvent, type Command } from "@/lib/regulatory/workflow";
import { auditCsv, maskContact, workspaceView } from "@/lib/regulatory/views";

export const config = { api: { bodyParser: { sizeLimit: "3mb" }, responseLimit: false } };

const readSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("view"), runId: id.optional() }).strict(),
  z.object({ action: z.literal("egov_revisions"), lawId: egovLawId }).strict(),
  z.object({ action: z.literal("audit"), format: z.enum(["json", "csv"]) }).strict(),
  z.object({ action: z.literal("output"), proposalId: id }).strict(),
  z.object({ action: z.literal("source"), versionId: id }).strict(),
  z.object({ action: z.literal("demo_start") }).strict(),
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
  events(revision: number): Promise<AuditEvent[]>;
}

interface DemoSession extends Snapshot {
  events: AuditEvent[];
  expires: number;
}
const demoSessions = new Map<string, DemoSession>();
const demoActor: Actor = { id: "demo-reviewer", role: "reviewer" };
const demoLimit = 64;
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
  };
}

async function productionStore(org: string, token: string): Promise<Store> {
  const { data: auth, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !auth.user) throw new RegError(401, "AUTH_REQUIRED");
  const userId = auth.user.id;
  const { data: member, error: memberError } = await supabaseAdmin.from("regulatory_members")
    .select("role").eq("org_id", org).eq("user_id", userId).maybeSingle();
  if (memberError) throw new RegError(503, "STORAGE_UNAVAILABLE");
  if (!member || (member.role !== "staff" && member.role !== "reviewer"))
    throw new RegError(403, "ORG_MEMBERSHIP_REQUIRED");
  return {
    actor: { id: userId, role: member.role },
    async read() {
      const { data, error } = await supabaseAdmin.from("regulatory_workspaces").select("revision,audit_head,state")
        .eq("org_id", org).maybeSingle();
      if (error) throw new RegError(503, "STORAGE_UNAVAILABLE");
      return data ? { state: data.state, revision: data.revision, head: data.audit_head } :
        { state: emptyWorkspace(), revision: 0, head: null };
    },
    async commit(snapshot, state, evt) {
      const { data, error } = await supabaseAdmin.rpc("commit_regulatory", {
        p_org: org, p_actor: userId, p_revision: snapshot.revision, p_state: state, p_event: evt,
      });
      if (error?.message === "regulatory_quota") throw new RegError(422, "WORKSPACE_QUOTA");
      if (error?.code === "42501") throw new RegError(403, "ORG_MEMBERSHIP_REQUIRED");
      if (error || typeof data !== "boolean") throw new RegError(503, "STORAGE_UNAVAILABLE");
      return data;
    },
    async events(revision) {
      const events: AuditEvent[] = [];
      for (let offset = 0; offset < revision; offset += 100) {
        const { data, error } = await supabaseAdmin.from("regulatory_events").select("revision,event")
          .eq("org_id", org).lte("revision", revision).order("revision").range(offset, Math.min(offset + 99, revision - 1));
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
    const detail = await execute(state, store.actor, command, now, jstToday());
    if (Buffer.byteLength(JSON.stringify(state)) > 22_000_000) throw new RegError(422, "WORKSPACE_QUOTA");
    const event = auditEvent(store.actor, command.action, now, detail, snapshot.head);
    if (!await store.commit(snapshot, state, event)) throw new RegError(409, "CONCURRENT_UPDATE_RETRY");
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
      const state = await seedDemo(now);
      if (demoSessions.size >= demoLimit) throw new RegError(429, "DEMO_LIMIT");
      const event = auditEvent(demoActor, "demo.start", now, {
        synthetic: true, regulations: state.regulations.map(reg => ({ version: reg.version_id, hash: reg.content_hash })),
        documents: state.documents.map(doc => ({ version: doc.document_version, hash: doc.content_hash })),
      }, null);
      demoSessions.set(key, { state, revision: 1, events: [event], head: event.event_hash, expires: Date.now() + demoTtl });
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
    const store = demo ? demoStore(token) : await productionStore(org.data!, token);
    const snapshot = await store.read();

    if (!read.success) {
      const command = commandSchema.safeParse(req.body);
      if (!command.success) throw new RegError(400, "INVALID_INPUT");
      if (demo && (command.data.action === "ingest" || command.data.action === "upload"))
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
      case "view":
        return res.status(200).json({ ...workspaceView(snapshot.state, store.actor, read.data.runId),
          bedrockEnabled: !demo && store.actor.role === "reviewer" && Boolean(process.env.REGULATORY_BEDROCK_MODEL_ID) });
      case "egov_revisions":
        if (demo || store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        return res.status(200).json(await listEgovRevisions(read.data.lawId));
      case "audit": {
        if (store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        const events = await store.events(snapshot.revision);
        if (!verifyAudit(events, snapshot.head)) throw new RegError(409, "AUDIT_CHAIN_INVALID");
        if (read.data.format === "csv") return download(res, "regulatory-audit.csv", "text/csv; charset=utf-8", auditCsv(events));
        return download(res, "regulatory-audit.json", "application/json; charset=utf-8",
          JSON.stringify({ verified: true, head: snapshot.head, events }, null, 2));
      }
      case "source": {
        if (store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        const version = read.data.versionId;
        const source = must(snapshot.state.regulations.find(reg => reg.version_id === version));
        return download(res, "source-" + version + ".bin", "application/octet-stream",
          Buffer.from(source.raw_content, source.raw_encoding));
      }
      case "output": {
        if (store.actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        const proposalId = read.data.proposalId;
        const item = must(snapshot.state.proposals.find(proposal => proposal.patch.proposal_id === proposalId));
        const doc = must(snapshot.state.documents.find(value => value.document_version === item.patch.document_version));
        if (doc.format === "pdf") {
          const segment = must(doc.segments.find(value => value.segment_id === item.patch.segment_id));
          return download(res, "pdf-review.json", "application/json; charset=utf-8", JSON.stringify({
            status: item.status, page: segment.page_number, offset: segment.source_offset,
            patch: { ...item.patch, original_text: maskContact(item.patch.original_text),
              proposed_text: maskContact(item.patch.proposed_text) },
          }, null, 2));
        }
        if (item.status !== "VERIFIED") throw new RegError(409, "VERIFIED_OUTPUT_REQUIRED");
        const output = must(snapshot.state.documents.find(value => value.document_version === item.appliedVersion));
        return download(res, "revised-" + output.document_id + "." + output.format, "application/octet-stream",
          Buffer.from(output.raw, "base64"));
      }
      default:
        throw new RegError(400, "INVALID_INPUT");
    }
  } catch (error) {
    if (error instanceof RegError) return res.status(error.status).json({ error: error.code });
    if (error instanceof z.ZodError) return res.status(422).json({ error: "PROPOSAL_VALIDATION_FAILED" });
    return res.status(500).json({ error: "REGULATORY_INTERNAL_ERROR" });
  }
}
