import { impactGraph } from "./graph";
import { latest, type Workspace } from "./model";
import { must, proposalHash, type Actor, type AuditEvent } from "./workflow";

export function workspaceView(state: Workspace, actor: Actor, runId?: string) {
  const run = runId ? must(state.runs.find(item => item.id === runId)) : state.runs.at(-1);
  const currentDocs = latest(state);
  return {
    role: actor.role,
    regulations: state.regulations.map(({ raw_content: _raw, normalized_content: _normalized, ...meta }) => meta),
    documents: currentDocs.map(({ raw: _raw, segments, ...doc }) => ({ ...doc, segmentCount: segments.length })),
    runs: state.runs.map(({ changes, impacts, ...item }) => ({ ...item, changeCount: changes.length, impactCount: impacts.length })),
    run: run ? {
      ...run,
      impacts: run.impacts.map(item => {
        const doc = must(state.documents.find(value => value.document_version === item.version));
        const segment = must(doc.segments.find(value => value.segment_id === item.segmentId));
        return { ...item, title: doc.title, format: doc.format, segment };
      }),
    } : null,
    proposals: state.proposals.map(proposal => ({ ...proposal, decisionHash: proposalHash(proposal) })),
    graph: run ? impactGraph(state, run) : null,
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

/** Display masking for summary exports. Authoritative evidence is retained for reviewer access. */
export function maskContact(text: string) {
  return text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[メールアドレス]")
    .replace(/(?<!\d)0\d{1,4}[-‐―]\d{1,4}[-‐―]\d{3,4}(?!\d)/g, "[電話番号]");
}
