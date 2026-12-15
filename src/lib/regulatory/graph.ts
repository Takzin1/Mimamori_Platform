import type { Run, Workspace } from "./model";

type Kind = "regulation" | "revision" | "clause" | "change" | "document" | "segment" | "proposal" | "approval";
type Relation = "AMENDS" | "REFERENCES" | "APPLIES_TO" | "POTENTIALLY_AFFECTS" | "DEPENDS_ON" |
  "REQUIRES_REVIEW" | "REQUIRES_REWRITE" | "DERIVED_FROM" | "SUPERSEDES";

export function impactGraph(workspace: Workspace, run: Run) {
  const nodes = new Map<string, { id: string; kind: Kind; label: string; detail?: string; sourceUrl?: string | null }>();
  const edges = new Map<string, { from: string; to: string; type: Relation }>();
  const node = (kind: Kind, key: string, label: string, detail?: string, sourceUrl?: string | null) => {
    const id = kind + ":" + key;
    nodes.set(id, { id, kind, label, detail, sourceUrl });
    return id;
  };
  const edge = (from: string, to: string, type: Relation) => edges.set(JSON.stringify([from, to, type]), { from, to, type });
  const before = workspace.regulations.find(item => item.version_id === run.beforeVersion)!;
  const after = workspace.regulations.find(item => item.version_id === run.afterVersion)!;
  const law = node("regulation", after.document_id, after.title);
  const oldVersion = node("revision", before.version_id, "改定前 " + before.version_id, undefined, before.source_url);
  const newVersion = node("revision", after.version_id, "改定後 " + after.version_id, undefined, after.source_url);
  edge(oldVersion, law, "DERIVED_FROM");
  edge(newVersion, oldVersion, "SUPERSEDES");
  for (const change of run.changes) {
    const delta = node("change", change.id, (change.after ?? change.before)?.label ?? "改定",
      change.kinds.join(" / "));
    edge(delta, newVersion, "DERIVED_FROM");
    if (change.before) edge(delta, node("clause", before.version_id + change.before.path,
      "改定前 " + change.before.label, change.before.text, before.source_url), "AMENDS");
    if (change.after) edge(delta, node("clause", after.version_id + change.after.path,
      "改定後 " + change.after.label, change.after.text, after.source_url), "DERIVED_FROM");
  }
  const docsById = new Map(workspace.documents.map(doc => [doc.document_version, doc]));
  const affected = new Set(run.impacts.filter(item => item.kind !== "NO_IMPACT").map(item => item.documentId));
  for (const item of run.impacts) {
    if (item.kind === "NO_IMPACT") continue;
    const doc = docsById.get(item.version);
    const part = doc?.segments.find(segment => segment.segment_id === item.segmentId);
    if (!doc || !part) continue;
    const document = node("document", doc.document_id, doc.title);
    const segment = node("segment", part.segment_id, doc.title + " §" + (part.paragraph_index + 1), part.text);
    edge(document, segment, "DEPENDS_ON");
    edge("change:" + item.changeId, segment, item.kind === "DIRECT_IMPACT" ? "REQUIRES_REWRITE" :
      item.kind === "HUMAN_REVIEW_REQUIRED" ? "REQUIRES_REVIEW" : "POTENTIALLY_AFFECTS");
    if (item.applicability === "MATCH") edge(law, document, "APPLIES_TO");
    for (const reference of part.cross_references.filter(ref => affected.has(ref))) {
      const related = workspace.documents.find(value => value.document_id === reference);
      if (related) edge(segment, node("document", reference, related.title), "REFERENCES");
    }
  }
  for (const proposal of workspace.proposals.filter(item => item.runId === run.id)) {
    const key = proposal.patch.proposal_id;
    const patch = node("proposal", key, "修正案", proposal.patch.proposed_text);
    edge(patch, "segment:" + proposal.patch.segment_id, "DERIVED_FROM");
    if (proposal.approvedHash) edge(node("approval", key, "管理者の承認", proposal.approvedHash), patch, "REFERENCES");
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], cycles: run.cycles };
}

export type ImpactGraph = ReturnType<typeof impactGraph>;
