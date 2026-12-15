import { scopedWorkspace } from "./access";
import { latest, RegError, type Workspace } from "./model";
import { maskContact } from "./privacy";
import type { Actor } from "./workflow";
import { compareRelatedDocuments } from "./consistency-v4";

export function candidateDetail(state: Workspace, actor: Actor, runId: string, candidateId: string) {
  const scoped = scopedWorkspace(state, actor);
  const run = scoped.runs.find(item => item.id === runId);
  const candidate = run?.recovery?.candidates.find(item => item.id === candidateId);
  const doc = scoped.documents.find(item => item.document_id === candidate?.documentId && item.document_version === candidate.version);
  const segment = doc?.segments.find(item => item.segment_id === candidate?.segmentId);
  const change = run?.changes.find(item => item.id === candidate?.changeId);
  const regulation = scoped.regulations.find(item => item.version_id === run?.afterVersion);
  if (!run || !candidate || !doc || !segment || !change || !regulation) throw new RegError(404, "NOT_FOUND");
  const limited = actor.grants?.[doc.document_id] === "view";
  const proposal = scoped.proposals.findLast(item => item.runId === runId && item.changeId === change.id &&
    item.patch.segment_id === segment.segment_id && item.patch.document_id === doc.document_id);
  const related = latest(scoped).filter(item => item.document_id === doc.document_id ||
    item.segments.some(part => part.cross_references.includes(doc.document_id)) ||
    segment.cross_references.includes(item.document_id) ||
    (item.service === doc.service && item.jurisdiction === doc.jurisdiction));
  return {
    id: candidate.id, tier: candidate.tier, title: limited ? maskContact(doc.title) : doc.title,
    current: limited ? maskContact(segment.text) : segment.text, page: segment.page_number, paragraph: segment.paragraph_index + 1,
    old: change.before?.text ?? null, next: change.after?.text ?? null,
    date: regulation.effective_date, effectiveOn: run.asOf, scope: regulation.scope,
    contextual: latest(scoped).find(item => item.document_id === doc.document_id)?.document_version === doc.document_version,
    proposal: proposal ? { id: proposal.patch.proposal_id, proposed: limited ? maskContact(proposal.patch.proposed_text) : proposal.patch.proposed_text,
      span: limited || !proposal.span ? null : { ...proposal.span, approval_status: proposal.status,
        verification_status: proposal.verification?.status ?? "HUMAN_REVIEW_REQUIRED" },
      status: proposal.status, verified: proposal.verification ?? null, reason: proposal.patch.change_reason } : null,
    evidence: candidate.evidence.map(item => limited ? { ...item, document: { ...item.document, start: null, end: null } } : item),
    consistency: compareRelatedDocuments(doc.document_id, segment, related, change, actor),
  };
}
