import { scopedWorkspace } from "./access";
import { crossDocumentConsistency } from "./consistency";
import { obligationGraph } from "./knowledge";
import { latest, RegError, type Workspace } from "./model";
import { maskContact } from "./privacy";
import { retrieveImpact } from "./retrieval";
import { regulationAt } from "./temporal";
import type { Actor } from "./workflow";
import { simulate } from "./simulation";

export function regulatoryTwin(workspace: Workspace, actor: Actor, pairs: { before: string; after: string }[],
  day: string, knownAt: string, now: string, historical: boolean) {
  const state = scopedWorkspace(workspace, actor);
  const dryRun = simulate(state, actor, pairs, day, knownAt, now, historical);
  const docs = latest(historical ? { ...state, documents: state.documents.filter(doc =>
    doc.registered_at && Date.parse(doc.registered_at) <= Date.parse(knownAt)) } : state);
  const discrepancies = crossDocumentConsistency(docs);
  const consistency = discrepancies.map(finding => ({ ...finding, subject: maskContact(finding.subject),
    positions: finding.positions.map(position => actor.grants?.[position.documentId] === "view"
      ? { ...position, quote: finding.kind === "RESPONSIBLE_PERSON" ? "担当者：[非表示]" : maskContact(position.quote),
        value: finding.kind === "RESPONSIBLE_PERSON" ? "[非表示]" : maskContact(position.value) } : position) }));
  const comparisons = pairs.map((pair, index) => {
    const before = state.regulations.find(item => item.version_id === pair.before);
    const after = state.regulations.find(item => item.version_id === pair.after);
    if (!before || !after) throw new RegError(404, "NOT_FOUND");
    const run = retrieveImpact(regulationAt(state, before, knownAt), regulationAt(state, after, knownAt), docs, day, "twin-" + index);
    return {
      before: pair.before, after: pair.after, obligations: run.obligationEvidence!.semantic,
      candidates: run.impacts.map(item => ({ documentId: item.documentId, changeId: item.changeId, segmentId: item.segmentId,
        kind: item.kind, evidence: item.evidence, applicability: item.applicability })),
      graph: obligationGraph(state, run, consistency),
    };
  });
  return { ...dryRun, comparisons, consistency,
    progress: state.proposals.filter(item => state.runs.some(run => run.id === item.runId &&
      pairs.some(pair => pair.before === run.beforeVersion && pair.after === run.afterVersion)))
      .map(item => ({ documentId: item.patch.document_id, status: item.status })),
  };
}
