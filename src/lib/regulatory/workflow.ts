import { randomUUID } from "node:crypto";
import { z } from "zod";
import { analyze, applicability, numbers } from "./analysis";
import { assessPublicPatch } from "./bedrock";
import { fileBytes, parseDocument, rewriteBytes } from "./documents";
import { ingest, ingestionSchema } from "./ingestion";
import { canonical, emptyWorkspace, format, id, latest, patchSchema, RegError, sha,
  type DocumentVersion, type Impact, type Proposal, type Regulation, type Run, type Workspace } from "./model";

const reason = z.string().trim().min(1).max(1500);
const docInput = z.object({
  document_id: id, title: z.string().trim().min(1).max(160), format,
  jurisdiction: z.string().trim().min(1).max(80), service: z.string().trim().min(1).max(80),
  content: z.string().max(2_000_004), expectedVersion: id.nullable().default(null),
}).strict();
export const commandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ingest"), input: ingestionSchema }).strict(),
  z.object({ action: z.literal("upload"), input: docInput }).strict(),
  z.object({ action: z.literal("analyze"), before: id, after: id }).strict(),
  z.object({ action: z.literal("propose"), runId: id, changeId: id, segmentId: id, assist: z.literal("bedrock").optional() }).strict(),
  z.object({ action: z.literal("review"), proposalId: id, decision: z.enum(["approve", "reject", "hold", "edit"]),
    reason, text: z.string().min(1).max(8000).optional(), decisionHash: z.string().regex(/^[a-f0-9]{64}$/),
    confirmed: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("apply"), proposalId: id }).strict(),
  z.object({ action: z.literal("rollback"), proposalId: id, reason }).strict(),
]);
export type Command = z.infer<typeof commandSchema>;
export type Actor = { id: string; role: "staff" | "reviewer" };
type EventData = Record<string, unknown>;
export const proposalHash = (proposal: Proposal) => sha(canonical(proposal.patch));

export function must<T>(value: T | undefined | null): T {
  if (value == null) throw new RegError(404, "NOT_FOUND");
  return value;
}

function recordRegulation(workspace: Workspace, regulation: Regulation) {
  if (workspace.regulations.some(r => r.version_id === regulation.version_id))
    throw new RegError(409, "REGULATION_VERSION_EXISTS");
  workspace.regulations.push(regulation);
}

function pair(workspace: Workspace, before: string, after: string): [Regulation, Regulation] {
  return [must(workspace.regulations.find(reg => reg.version_id === before)),
    must(workspace.regulations.find(reg => reg.version_id === after))];
}

function target(workspace: Workspace, run: Run, impact: Impact) {
  const doc = must(workspace.documents.find(item => item.document_id === impact.documentId && item.document_version === impact.version));
  const segment = must(doc.segments.find(item => item.segment_id === impact.segmentId));
  const change = must(run.changes.find(item => item.id === impact.changeId));
  return { doc, segment, change };
}

function ensureCurrent(workspace: Workspace, doc: DocumentVersion) {
  if (latest(workspace).find(item => item.document_id === doc.document_id)?.document_version !== doc.document_version)
    throw new RegError(409, "DOCUMENT_VERSION_CONFLICT");
}

function propose(workspace: Workspace, run: Run, impact: Impact, asOf: string) {
  const [before, after] = pair(workspace, run.beforeVersion, run.afterVersion);
  const { doc, segment, change } = target(workspace, run, impact);
  ensureCurrent(workspace, doc);
  if (impact.kind !== "DIRECT_IMPACT" || applicability(after, doc, asOf, change) !== "MATCH" || !change.before || !change.after)
    throw new RegError(409, "EVIDENCE_OR_SCOPE_REQUIRED");
  if (workspace.proposals.some(item => item.patch.segment_id === segment.segment_id &&
    item.patch.document_version === doc.document_version && item.changeId === change.id &&
    !["REJECTED", "CONFLICT", "ROLLED_BACK"].includes(item.status))) throw new RegError(409, "PROPOSAL_EXISTS");

  const old = change.before.text;
  const next = change.after.text;
  if (!old || !next || old === next || /[\r\n]/.test(next) ||
      segment.text.indexOf(old) < 0 || segment.text.indexOf(old) !== segment.text.lastIndexOf(old))
    throw new RegError(422, "LOCAL_REWRITE_UNAVAILABLE");

  const citation = (reg: Regulation, unit: NonNullable<typeof change.before>) => ({
    document_id: reg.document_id, version_id: reg.version_id, source_url: reg.source_url,
    content_hash: reg.content_hash, path: unit.path, quote: unit.text,
  });
  const patch = patchSchema.parse({
    proposal_id: randomUUID(), document_id: doc.document_id, document_version: doc.document_version,
    segment_id: segment.segment_id, original_text: segment.text, proposed_text: segment.text.replace(old, () => next),
    change_reason: "改定前の条文と一致する記載を、改定後の条文の記載に更新します。",
    source_citations: [citation(before, change.before), citation(after, change.after)],
    applicability_conditions: after.scope, risk_flags: change.kinds,
    expected_before_hash: segment.content_hash, requires_human_review: true,
  });
  const proposal: Proposal = { patch, status: "PROPOSED", runId: run.id, changeId: change.id };
  return proposal;
}

function validateManualText(text: string, proposal: Proposal) {
  const { patch } = proposal;
  if (!text.trim() || text === patch.original_text || /[\x00-\x1f\x7f]/.test(text))
    throw new RegError(422, "INVALID_MANUAL_TEXT");
  // Preserve the full ordered sequence of numeric tokens in the grounded proposal.
  if (canonical(numbers(text)) !== canonical(numbers(patch.proposed_text)))
    throw new RegError(422, "MANUAL_NUMBERS_MUST_MATCH");
}

async function apply(workspace: Workspace, proposal: Proposal, nowDate: string): Promise<EventData> {
  if (proposal.status !== "APPROVED" || proposal.approvedHash !== proposalHash(proposal))
    throw new RegError(409, "APPROVAL_REQUIRED");
  const run = must(workspace.runs.find(item => item.id === proposal.runId));
  const impact = must(run.impacts.find(item => item.changeId === proposal.changeId && item.segmentId === proposal.patch.segment_id));
  const { doc, segment, change } = target(workspace, run, impact);
  const [, after] = pair(workspace, run.beforeVersion, run.afterVersion);
  const current = must(latest(workspace).find(item => item.document_id === doc.document_id));
  if (current.document_version !== doc.document_version || segment.content_hash !== proposal.patch.expected_before_hash) {
    proposal.status = "CONFLICT";
    return { proposalId: proposal.patch.proposal_id, status: proposal.status, expected: doc.document_version,
      actual: current.document_version };
  }
  if (applicability(after, doc, nowDate, change) !== "MATCH") throw new RegError(409, "EVIDENCE_OR_SCOPE_REQUIRED");

  const bytes = await rewriteBytes(doc, segment, proposal.patch.proposed_text);
  const revised = await parseDocument({ document_id: doc.document_id, document_version: randomUUID(), title: doc.title,
    format: doc.format, jurisdiction: doc.jurisdiction, service: doc.service }, bytes);
  if (revised.segments.length !== doc.segments.length || revised.segments.some((part, index) => {
    const prior = doc.segments[index];
    return part.segment_id !== prior.segment_id || part.location !== prior.location ||
      (part.segment_id === segment.segment_id ? part.text !== proposal.patch.proposed_text :
        part.content_hash !== prior.content_hash || canonical(part.heading_path) !== canonical(prior.heading_path));
  })) throw new RegError(422, "PRESERVATION_CHECK_FAILED");

  workspace.documents.push(revised);
  proposal.appliedVersion = revised.document_version;
  proposal.status = "VERIFIED";
  return { proposalId: proposal.patch.proposal_id, status: proposal.status, transitions: ["APPLIED", "VERIFIED"],
    beforeVersion: doc.document_version, afterVersion: revised.document_version, beforeHash: doc.content_hash,
    afterHash: revised.content_hash, unchangedSegments: doc.segments.length - 1,
    beforeText: segment.text, afterText: proposal.patch.proposed_text };
}

export async function execute(
  workspace: Workspace, actor: Actor, command: Command, now: string, today: string,
  transport: typeof fetch = fetch,
): Promise<EventData> {
  if ((command.action === "review" || command.action === "apply" || command.action === "rollback" ||
    command.action === "ingest" || command.action === "upload") && actor.role !== "reviewer")
    throw new RegError(403, "REVIEWER_REQUIRED");

  switch (command.action) {
    case "ingest": {
      const reg = await ingest(command.input, now, transport);
      recordRegulation(workspace, reg);
      return { documentId: reg.document_id, version: reg.version_id, source: reg.source, sourceUrl: reg.source_url,
        rawHash: reg.content_hash, parser: reg.parser_version };
    }
    case "upload": {
      const { content, expectedVersion, ...meta } = command.input;
      const current = latest(workspace).find(doc => doc.document_id === meta.document_id);
      if ((current?.document_version ?? null) !== expectedVersion) throw new RegError(409, "DOCUMENT_VERSION_CONFLICT");
      const doc = await parseDocument({ ...meta, document_version: randomUUID() }, fileBytes(content));
      workspace.documents.push(doc);
      return { documentId: doc.document_id, version: doc.document_version, previousVersion: expectedVersion,
        beforeHash: current?.content_hash ?? null, afterHash: doc.content_hash, segments: doc.segments.length };
    }
    case "analyze": {
      const [before, after] = pair(workspace, command.before, command.after);
      if (before.effective_date && after.effective_date && before.effective_date > after.effective_date)
        throw new RegError(400, "REVERSED_VERSIONS");
      const run = analyze(before, after, latest(workspace), today, randomUUID());
      workspace.runs.push(run);
      return { runId: run.id, transitions: ["DETECTED", "ANALYZED"], sourceVersions: [run.beforeVersion, run.afterVersion],
        sourceHashes: [before.content_hash, after.content_hash], documents: run.corpus, changes: run.changes,
        results: run.impacts, cycles: run.cycles, searchVersion: "bm25-charcos-rrf/1", asOf: today };
    }
    case "propose": {
      const run = must(workspace.runs.find(item => item.id === command.runId));
      const impact = must(run.impacts.find(item => item.changeId === command.changeId && item.segmentId === command.segmentId));
      const proposal = propose(workspace, run, impact, today);
      let assessment: Awaited<ReturnType<typeof assessPublicPatch>> | null = null;
      if (command.assist === "bedrock") {
        if (actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
        const [before, after] = pair(workspace, run.beforeVersion, run.afterVersion);
        if (before.source !== "egov" || after.source !== "egov") throw new RegError(422, "PUBLIC_EVIDENCE_REQUIRED");
        assessment = await assessPublicPatch(proposal.patch, process.env.REGULATORY_BEDROCK_MODEL_ID ?? "");
        if (assessment.risk !== "none") {
          proposal.status = "REVIEW_REQUIRED";
          proposal.patch.risk_flags.push("BEDROCK_" + assessment.risk.toUpperCase());
        }
      }
      workspace.proposals.push(proposal);
      return { proposalId: proposal.patch.proposal_id, runId: run.id, status: proposal.status,
        model: assessment?.model ?? null, modelVersion: assessment?.modelVersion ?? null,
        promptVersion: assessment?.promptVersion ?? null, assessment, generator: "grounded-verbatim-substring/1", patch: proposal.patch };
    }
    case "review": {
      const proposal = must(workspace.proposals.find(item => item.patch.proposal_id === command.proposalId));
      if (!["PROPOSED", "REVIEW_REQUIRED"].includes(proposal.status) || command.decisionHash !== proposalHash(proposal))
        throw new RegError(409, "PROPOSAL_VERSION_CONFLICT");
      const before = proposal.patch.proposed_text;
      if (command.decision === "approve") {
        if (!command.confirmed) throw new RegError(400, "HUMAN_CONFIRMATION_REQUIRED");
        const doc = must(workspace.documents.find(item => item.document_version === proposal.patch.document_version));
        ensureCurrent(workspace, doc);
        proposal.approvedHash = proposalHash(proposal);
        proposal.status = "APPROVED";
      } else if (command.decision === "reject") {
        proposal.status = "REJECTED";
      } else {
        if (command.decision === "edit") {
          if (command.text === undefined) throw new RegError(400, "REVIEW_TEXT_REQUIRED");
          validateManualText(command.text, proposal);
          proposal.patch = patchSchema.parse({ ...proposal.patch, proposed_text: command.text });
        }
        proposal.status = "REVIEW_REQUIRED";
      }
      return { proposalId: command.proposalId, decision: command.decision, status: proposal.status,
        reason: command.reason, confirmed: command.confirmed ?? false,
        beforeText: before, afterText: proposal.patch.proposed_text, approvedHash: proposal.approvedHash ?? null };
    }
    case "apply":
      return apply(workspace, must(workspace.proposals.find(item => item.patch.proposal_id === command.proposalId)), today);
    case "rollback": {
      const proposal = must(workspace.proposals.find(item => item.patch.proposal_id === command.proposalId));
      if (proposal.status !== "VERIFIED") throw new RegError(409, "ROLLBACK_NOT_AVAILABLE");
      const applied = must(workspace.documents.find(doc => doc.document_version === proposal.appliedVersion));
      ensureCurrent(workspace, applied);
      const original = must(workspace.documents.find(doc => doc.document_version === proposal.patch.document_version));
      const version = randomUUID();
      workspace.documents.push({ ...original, document_version: version,
        segments: original.segments.map(segment => ({ ...segment, document_version: version })) });
      proposal.status = "ROLLED_BACK";
      return { proposalId: command.proposalId, status: proposal.status, reason: command.reason,
        beforeHash: applied.content_hash, afterHash: original.content_hash, afterVersion: version };
    }
  }
}

export interface AuditEvent {
  run_id: string;
  actor: string;
  action: string;
  timestamp: string;
  detail: EventData;
  previous_hash: string | null;
  event_hash: string;
}

export function auditEvent(actor: Actor, action: string, now: string, detail: EventData, previous: string | null): AuditEvent {
  const event = { run_id: randomUUID(), actor: actor.id, action, timestamp: now, detail, previous_hash: previous };
  return { ...event, event_hash: sha(canonical(event)) };
}

export function verifyAudit(events: AuditEvent[], expectedHead: string | null) {
  let previous = null;
  for (const { event_hash, ...event } of events) {
    if (event.previous_hash !== previous || event_hash !== sha(canonical(event))) return false;
    previous = event_hash;
  }
  return previous === expectedHead;
}

export { emptyWorkspace };
