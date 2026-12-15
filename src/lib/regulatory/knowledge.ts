import type { ConsistencyFinding } from "./consistency";
import { maskContact } from "./privacy";
import { sha, type Run, type Workspace } from "./model";

type NodeKind = "LAW" | "PROVISION" | "VERSION" | "OBLIGATION" | "CONDITION" | "EXCEPTION" | "SERVICE" | "DOCUMENT" | "SEGMENT" | "PATCH";
type EdgeKind = "IMPOSES" | "APPLIES_TO" | "EXEMPTS" | "REFERENCES" | "DELEGATES" | "SUPERSEDES" |
  "IMPLEMENTS" | "POTENTIALLY_CONTRADICTS" | "REQUIRES_REVIEW";
type Origin = "SOURCE" | "HUMAN" | "INFERRED";

export function obligationGraph(state: Workspace, run: Run, consistency: ConsistencyFinding[] = []) {
  const nodes = new Map<string, { id: string; kind: NodeKind; label: string; source?: string | null }>();
  const edges = new Map<string, { from: string; to: string; kind: EdgeKind; origin: Origin; evidence?: string }>();
  function add(kind: NodeKind, key: string, label: string, source?: string | null) {
    const id = kind + ":" + key;
    if (nodes.size < 4500 && !nodes.has(id)) nodes.set(id, { id, kind, label, source });
    return id;
  }
  function relate(from: string, to: string, kind: EdgeKind, origin: Origin, evidence?: string) {
    if (!nodes.has(from) || !nodes.has(to) || from === to || edges.size >= 8000) return;
    edges.set(JSON.stringify([from, to, kind, origin]), { from, to, kind, origin, evidence });
  }
  const revisions = new Map(state.regulations.map(reg => [reg.version_id, reg]));
  const lawVersion = (version: string) => {
    const reg = revisions.get(version);
    if (!reg) return null;
    const law = add("LAW", reg.document_id, reg.title, reg.source_url);
    const revision = add("VERSION", reg.version_id, reg.version_id, reg.source_url);
    relate(revision, law, "REFERENCES", "SOURCE", reg.content_hash);
    return revision;
  };
  const old = lawVersion(run.beforeVersion), next = lawVersion(run.afterVersion);
  if (old && next) relate(next, old, "SUPERSEDES", "SOURCE", "選択された比較版");
  const nextObligation = new Map<string, string>();
  for (const change of run.obligationEvidence?.semantic ?? []) {
    for (const obligation of [change.before, change.after]) {
      if (!obligation) continue;
      const provision = add("PROVISION", obligation.source_version + obligation.article_reference,
        obligation.article_reference, obligation.source_url);
      const subject = add("OBLIGATION", obligation.obligation_id,
        obligation.regulated_object?.quote ?? obligation.article_reference, obligation.source_url);
      const version = lawVersion(obligation.source_version);
      if (version) relate(version, provision, "REFERENCES", "SOURCE", obligation.evidence_hash);
      relate(provision, subject, obligation.obligation_type === "UNKNOWN" ? "REQUIRES_REVIEW" : "IMPOSES",
        obligation.obligation_type === "UNKNOWN" ? "INFERRED" : "SOURCE", obligation.evidence_hash);
      if (obligation === change.after) nextObligation.set(change.changeId, subject);
      for (const service of obligation.applicability_conditions.registered.services)
        relate(subject, add("SERVICE", service, service), "APPLIES_TO", "HUMAN", "登録されたサービス条件");
      for (const scope of obligation.applicability_conditions.quoted)
        relate(subject, add("CONDITION", obligation.obligation_id + scope.start, scope.quote), "APPLIES_TO", "SOURCE", obligation.evidence_hash);
      for (const exception of obligation.exceptions)
        relate(subject, add("EXCEPTION", obligation.obligation_id + exception.start, exception.quote), "EXEMPTS", "SOURCE", obligation.evidence_hash);
      for (const delegated of obligation.delegated_rules)
        relate(subject, add("PROVISION", "delegation-" + sha(delegated.quote).slice(0, 20), delegated.quote),
          "DELEGATES", "SOURCE", obligation.evidence_hash);
      for (const reference of obligation.referenced_provisions)
        relate(subject, add("PROVISION", "reference-" + obligation.source_document_id + reference.quote, reference.quote),
          "REFERENCES", "SOURCE", obligation.evidence_hash);
    }
  }
  const docs = new Map(state.documents.map(doc => [doc.document_version, doc]));
  function segment(version: string, segmentId: string) {
    const doc = docs.get(version);
    if (!doc) return null;
    const part = doc.segments.find(item => item.segment_id === segmentId);
    if (!part) return null;
    const document = add("DOCUMENT", doc.document_id, maskContact(doc.title));
    const id = add("SEGMENT", version + ":" + segmentId, "段落 " + (part.paragraph_index + 1));
    relate(document, id, "REFERENCES", "SOURCE", part.content_hash);
    return id;
  }
  for (const impact of run.impacts) {
    const id = segment(impact.version, impact.segmentId);
    const obligation = nextObligation.get(impact.changeId);
    if (id && obligation) relate(id, obligation, "REQUIRES_REVIEW", "INFERRED", impact.evidence[0]);
  }
  for (const proposal of state.proposals.filter(item => item.runId === run.id)) {
    const doc = segment(proposal.patch.document_version, proposal.patch.segment_id);
    if (!doc) continue;
    const patch = add("PATCH", proposal.patch.proposal_id, proposal.status);
    const applied = proposal.status === "VERIFIED";
    relate(patch, doc, applied ? "IMPLEMENTS" : "REQUIRES_REVIEW", applied ? "HUMAN" : "INFERRED");
  }
  for (const finding of consistency) {
    const positions = finding.positions.map(item => segment(item.version, item.segmentId)).filter((item): item is string => Boolean(item));
    for (const [first, ...others] of [positions]) if (first) for (const other of others)
      relate(first, other, "POTENTIALLY_CONTRADICTS", "INFERRED", finding.id);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}
