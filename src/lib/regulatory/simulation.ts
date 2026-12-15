import { analyze } from "./analysis";
import { canView } from "./access";
import { latest, RegError, type Workspace } from "./model";
import { regulationAt, timeline } from "./temporal";
import type { Actor } from "./workflow";

export function simulate(workspace: Workspace, actor: Actor, pairs: { before: string; after: string }[],
  validOn: string, knownAt: string, now: string, historical: boolean) {
  if (Date.parse(knownAt) > Date.parse(now)) throw new RegError(422, "VERSION_NOT_OBSERVED_AS_OF");
  const docs = latest(historical ? { ...workspace, documents: workspace.documents.filter(doc =>
    doc.registered_at && Date.parse(doc.registered_at) <= Date.parse(knownAt)) } : workspace)
    .filter(doc => canView(actor, doc.document_id));
  const temporal = timeline(workspace, validOn, knownAt, !historical);
  const dependencies = workspace.dependencies?.filter(edge => !edge.registeredAt || Date.parse(edge.registeredAt) <= Date.parse(knownAt));
  const results = pairs.map(({ before, after }, index) => {
    const old = workspace.regulations.find(reg => reg.version_id === before);
    const next = workspace.regulations.find(reg => reg.version_id === after);
    if (!old || !next) throw new RegError(404, "NOT_FOUND");
    const timing = temporal.entries.find(entry => entry.version_id === after);
    if (!timing || !temporal.entries.some(entry => entry.version_id === before))
      throw new RegError(422, "VERSION_NOT_OBSERVED_AS_OF");
    const registered = regulationAt(workspace, next, knownAt);
    const candidate = ["OVERLAP", "SUPERSEDED"].includes(timing.status) ?
      { ...registered, scope: { ...registered.scope, conditions: "複数の改正版の適用確認が必要です" } } : registered;
    const run = analyze(regulationAt(workspace, old, knownAt), candidate, docs, validOn, "simulation-" + index, { dependencies });
    const affected = run.impacts.filter(impact => impact.kind !== "NO_IMPACT");
    const unresolved = affected.filter(impact => impact.applicability !== "MATCH" || impact.kind === "HUMAN_REVIEW_REQUIRED");
    const potentialPatches = affected.flatMap(impact => {
      if (impact.kind !== "DIRECT_IMPACT") return [];
      const doc = docs.find(doc => doc.document_id === impact.documentId);
      const segment = doc?.segments.find(segment => segment.segment_id === impact.segmentId);
      const change = run.changes.find(change => change.id === impact.changeId);
      if (!segment || !doc || !change?.before || !change.after || doc.format === "pdf") return [];
      const offset = segment.text.indexOf(change.before.text);
      if (offset < 0 || offset !== segment.text.lastIndexOf(change.before.text)) return [];
      return [{ documentId: doc.document_id, segmentId: segment.segment_id, version: doc.document_version,
        replacement: change.after.text }];
    });
    const daysToEffective = next.effective_date ?
      Math.round((Date.parse(next.effective_date) - Date.parse(validOn)) / 86_400_000) : null;
    return { before, after, timing: timing.status, daysToEffective, affected, unresolved, potentialPatches, run };
  });
  const impacted = results.flatMap(item => item.affected);
  const candidates = results.flatMap(item => item.potentialPatches);
  const inconsistent = new Map<string, Set<string>>();
  for (const item of candidates) {
    const values = inconsistent.get(item.segmentId) ?? new Set<string>();
    values.add(item.replacement);
    inconsistent.set(item.segmentId, values);
  }
  const conflicts = [...inconsistent].filter(([, values]) => values.size > 1).map(([segmentId]) => ({
    type: "OVERLAPPING_EDIT" as const, segmentId, detail: "複数の改定から異なる置換候補",
  }));
  const crossDocument = results.flatMap(value => value.affected.filter(impact => impact.kind === "INDIRECT_IMPACT")
    .map(impact => ({ type: "DEPENDENT_DOCUMENT_REVIEW" as const, documentId: impact.documentId,
      segmentId: impact.segmentId, detail: "参照先を修正した場合に記載の不整合がないか確認" })));

  const direct = impacted.filter(item => item.kind === "DIRECT_IMPACT").length;
  const indirect = impacted.filter(item => item.kind === "INDIRECT_IMPACT").length;
  const review = impacted.length - direct - indirect;
  return {
    mode: "DRY_RUN" as const, validOn, knownAt,
    summary: { documents: new Set(impacted.map(item => item.documentId)).size, segments: new Set(impacted.map(item => item.segmentId)).size,
      direct, indirect, review, proposed: candidates.length },
    schedules: results.map(item => ({
      before: item.before, after: item.after, timing: item.timing, daysToEffective: item.daysToEffective,
    })),
    unresolved: results.flatMap(item => item.unresolved).map(item => ({
      documentId: item.documentId, segmentId: item.segmentId, reason: item.applicability, evidence: item.evidence,
    })),
    inconsistencies: [...conflicts, ...crossDocument],
    estimate: { measured: false as const, minutes: direct * 4 + indirect * 2 + review * 5,
      assumptions: { minutesPerDirect: 4, minutesPerIndirect: 2, minutesPerReview: 5 } },
    transitionCandidates: [...new Set(results.filter(item => item.timing === "TRANSITION" ||
      item.run.changes.some(change => change.after?.timing === "transition" || change.before?.timing === "transition"))
      .flatMap(item => item.affected.map(impact => impact.documentId)))],
  };
}
