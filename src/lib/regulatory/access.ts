import { RegError, type Workspace } from "./model";
import type { Actor, Command } from "./workflow";

export type Access = "view" | "edit" | "approve";
export const editor = (actor: Actor) => actor.role === "editor" || actor.role === "staff";
export const canView = (actor: Actor, documentId: string) => !actor.grants || Object.hasOwn(actor.grants, documentId);

export function requireDocument(actor: Actor, documentId: string, mode: Access) {
  if (!actor.grants) return; // The synthetic workflow and isolated engine tests do not use the production store.
  if (!canView(actor, documentId)) throw new RegError(404, "NOT_FOUND");
  if (mode !== "view" && actor.grants[documentId] !== mode) throw new RegError(403, "DOCUMENT_PERMISSION_REQUIRED");
}

export function authorize(state: Workspace, actor: Actor, command: Command) {
  if (!actor.grants) return;
  const action = command.action;
  if (action === "ingest" || action === "monitor_register" || action === "monitor_poll" || action === "temporal_record" || action === "dependency" || action === "apply" || action === "rollback" || (action === "review" && command.decision !== "edit")) {
    if (actor.role !== "reviewer") throw new RegError(403, "REVIEWER_REQUIRED");
  }
  if ((action === "upload" || action === "propose" || (action === "review" && command.decision === "edit")) && !editor(actor))
    throw new RegError(403, "EDITOR_REQUIRED");
  if ((action === "analyze" || action === "analysis_queue" || action === "analysis_job_run") && actor.role === "viewer") throw new RegError(403, "EDITOR_REQUIRED");

  if (action === "dependency") {
    for (const endpoint of [command.input.from, command.input.to])
      if (endpoint.kind === "document") requireDocument(actor, endpoint.id, "approve");
  } else if (action === "upload") {
    const documentId = command.input.document_id;
    if (state.documents.some(doc => doc.document_id === documentId)) requireDocument(actor, documentId, "edit");
  } else if (action === "propose") {
    const run = state.runs.find(run => run.id === command.runId);
    const impact = run?.impacts.find(impact => impact.segmentId === command.segmentId && impact.changeId === command.changeId);
    if (!impact) throw new RegError(404, "NOT_FOUND");
    requireDocument(actor, impact.documentId, "edit");
  } else if (action === "review" || action === "apply" || action === "rollback") {
    const proposal = state.proposals.find(item => item.patch.proposal_id === command.proposalId);
    if (!proposal) throw new RegError(404, "NOT_FOUND");
    requireDocument(actor, proposal.patch.document_id, action === "review" && command.decision === "edit" ? "edit" : "approve");
  }
}

export function scopedWorkspace(state: Workspace, actor: Actor): Workspace {
  if (!actor.grants) return state;
  const runs = state.runs.filter(run =>
    run.corpus.every(doc => canView(actor, doc.documentId)) && run.impacts.every(impact => canView(actor, impact.documentId)));
  return {
    regulations: state.regulations,
    documents: state.documents.filter(doc => canView(actor, doc.document_id)),
    proposals: state.proposals.filter(item => canView(actor, item.patch.document_id)),
    runs,
    temporalRecords: state.temporalRecords,
    dependencies: state.dependencies?.filter(edge => [edge.from, edge.to].every(node =>
      node.kind === "clause" || canView(actor, node.id))),
  };
}
