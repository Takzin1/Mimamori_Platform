import { maskContact } from "./privacy";
export { maskContact } from "./privacy";
import { scopedWorkspace } from "./access";
import { obligationGraph } from "./knowledge";
import { impactGraph } from "./graph";
import { latest, type Workspace } from "./model";
import { must, proposalHash, type Actor, type AuditEvent } from "./workflow";

export function workspaceView(fullState: Workspace, actor: Actor, runId?: string) {
  const state = scopedWorkspace(fullState, actor);
  const run = runId ? must(state.runs.find(item => item.id === runId)) : state.runs.at(-1);
  const currentDocs = latest(state);
  return {
    role: actor.role,
    access: actor.grants ?? null,
    regulations: state.regulations.map(({ raw_content: _raw, normalized_content: _normalized, ...meta }) => meta),
    documents: currentDocs.map(({ raw: _raw, segments, ...doc }) => ({
      ...doc, title: actor.grants?.[doc.document_id] === "view" ? maskContact(doc.title) : doc.title, segmentCount: segments.length,
    })),
    runs: state.runs.map(({ changes, impacts, obligationEvidence, dependencies, recovery, ...item }) => ({ ...item, changeCount: changes.length, impactCount: impacts.length })),
    run: run ? {
      ...run,
      dependencies: run.dependencies?.map(edge => ({ ...edge, evidence: maskContact(edge.evidence) })),
      impacts: run.impacts.map(item => {
        const doc = must(state.documents.find(value => value.document_version === item.version));
        const segment = must(doc.segments.find(value => value.segment_id === item.segmentId));
        const limited = actor.grants?.[doc.document_id] === "view";
        const rendered = limited ? { ...segment, text: maskContact(segment.text),
          heading_path: segment.heading_path.map(maskContact) } : segment;
        return { ...item, title: limited ? maskContact(doc.title) : doc.title, format: doc.format, segment: rendered };
      }),
    } : null,
    proposals: state.proposals.map(proposal => ({ ...proposal, decisionHash: proposalHash(proposal),
      span: actor.grants?.[proposal.patch.document_id] === "view" ? undefined : proposal.span,
      patch: actor.grants?.[proposal.patch.document_id] === "view" ? { ...proposal.patch,
        original_text: maskContact(proposal.patch.original_text), proposed_text: maskContact(proposal.patch.proposed_text),
      } : proposal.patch })),
    graph: run ? impactGraph(state, run, actor) : null,
    obligationsGraph: run?.obligationEvidence ? obligationGraph(state, run) : null,
  };
}

export type WorkspaceView = ReturnType<typeof workspaceView>;

function csv(value: unknown) {
  const text = String(value ?? "");
  return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
}

export function auditCsv(events: AuditEvent[]) {
  return [
    ["run_id", "actor", "action", "timestamp", "previous_hash", "event_hash", "detail"],
    ...events.map(event => [event.run_id, event.actor, event.action, event.timestamp,
      event.previous_hash, event.event_hash, JSON.stringify(event.detail)]),
  ].map(row => row.map(csv).join(",")).join("\r\n");
}

/** Verify the chain before calling this projection. Org-level exports contain integrity metadata only. */
export function auditMetadata(event: AuditEvent): AuditEvent {
  const code = event.action === "command.error" && typeof event.detail.code === "string" ? event.detail.code : null;
  return { ...event, detail: code ? { code } : {} };
}
