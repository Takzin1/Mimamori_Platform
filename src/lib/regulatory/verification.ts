import { checkSpan, type EditRange } from "./span";
import { applicability, compareVersions, exactReference } from "./analysis";
import { verifyStoredQuote } from "./ingestion";
import { checkCurrentLaw, regulationAt } from "./temporal";
import { parseDocument, rewriteBytes } from "./documents";
import { canonical, patchSchema, RegError, sha, type DocumentVersion, type Proposal, type Workspace } from "./model";

export type VerificationStatus = "VERIFIED" | "WARNING" | "CONTRADICTION" |
  "MISSING_EVIDENCE" | "UNSUPPORTED_STRUCTURE" | "HUMAN_REVIEW_REQUIRED";
export interface Verification {
  version: "independent/1";
  status: VerificationStatus;
  findings: string[];
  retainedSegments?: number;
}

const result = (status: VerificationStatus, ...findings: string[]): Verification =>
  ({ version: "independent/1", status, findings });

/** Validate persisted evidence and intended operation without consulting the patch generator or model. */
export function verifyProposal(workspace: Workspace, proposal: Proposal, date: string, knownAt = "9999-12-31T23:59:59Z"): Verification {
  const decoded = patchSchema.safeParse(proposal.patch);
  if (!decoded.success) return result("MISSING_EVIDENCE", "PATCH_SCHEMA");
  const patch = decoded.data;
  const run = workspace.runs.find(item => item.id === proposal.runId);
  const impact = run?.impacts.find(item => item.changeId === proposal.changeId && item.segmentId === patch.segment_id &&
    item.documentId === patch.document_id && item.version === patch.document_version);
  const doc = workspace.documents.find(item => item.document_id === patch.document_id && item.document_version === patch.document_version);
  const segment = doc?.segments.find(item => item.segment_id === patch.segment_id);
  const before = workspace.regulations.find(item => item.version_id === run?.beforeVersion);
  const sourceAfter = workspace.regulations.find(item => item.version_id === run?.afterVersion);
  if (!run || !impact || !doc || !segment || !before || !sourceAfter)
    return result("MISSING_EVIDENCE", "RUN_OR_SOURCE_MISSING");
  const after = regulationAt(workspace, sourceAfter, knownAt);

  if (before.document_id !== after.document_id || before.source !== after.source ||
      sha(Buffer.from(doc.raw, "base64")) !== doc.content_hash ||
      sha(segment.text) !== segment.content_hash || patch.original_text !== segment.text ||
      patch.expected_before_hash !== segment.content_hash ||
      canonical(patch.applicability_conditions) !== canonical(after.scope))
    return result("CONTRADICTION", "IDENTITY_OR_HASH_MISMATCH");

  const [oldCitation, newCitation] = patch.source_citations;
  const matching = ([before, after] as const).every((reg, index) => {
    const citation = patch.source_citations[index];
    return citation.document_id === reg.document_id && citation.version_id === reg.version_id &&
      citation.source_url === reg.source_url && citation.content_hash === reg.content_hash &&
      sha(Buffer.from(reg.raw_content, reg.raw_encoding)) === reg.content_hash &&
      reg.normalized_content.some(unit => unit.path === citation.path && unit.text === citation.quote);
  });
  if (!matching) return result("MISSING_EVIDENCE", "VERSIONED_CITATION_MISMATCH");

  const change = compareVersions(before, after).find(item =>
    item.id === proposal.changeId && item.before?.path === oldCitation.path && item.after?.path === newCitation.path);
  if (!change?.substantive || !change.before || !change.after)
    return result("MISSING_EVIDENCE", "CHANGE_PAIR_MISMATCH");
  if (impact.kind !== "DIRECT_IMPACT" || !checkCurrentLaw(workspace, after, date, knownAt) || applicability(after, doc, date, change) !== "MATCH")
    return result("HUMAN_REVIEW_REQUIRED", "APPLICABILITY_OR_INDIRECT");

  if (!exactReference(segment.text, before, change) && !exactReference(segment.text, after, change))
    return result("MISSING_EVIDENCE", "EXPLICIT_LEGAL_REFERENCE_MISSING");
  const index = segment.text.indexOf(oldCitation.quote);
  if (index < 0 || index !== segment.text.lastIndexOf(oldCitation.quote))
    return result("MISSING_EVIDENCE", "SOURCE_QUOTE_NOT_UNIQUE");
  const expected = segment.text.slice(0, index) + newCitation.quote + segment.text.slice(index + oldCitation.quote.length);
  // This proof holds for wording, units, amounts, dates and obligations together.
  // Free-form alternatives remain review material until independently grounded.
  if (patch.proposed_text !== expected)
    return result("CONTRADICTION", "REPLACEMENT_OUTSIDE_VERIFIED_QUOTE");
  if (run.recovery) {
    const queue = run.recovery.candidates.find(row => row.changeId === change.id && row.segmentId === segment.segment_id &&
      row.documentId === doc.document_id && row.version === doc.document_version);
    if (!queue || queue.tier !== 1 || !proposal.span || proposal.span.patch_id !== patch.proposal_id)
      return result("MISSING_EVIDENCE", "SPAN_EVIDENCE_REQUIRED");
    try { checkSpan(proposal.span, doc, segment, expected, queue.evidence.map(item => item.id)); }
    catch { return result("CONTRADICTION", "SPAN_HASH_OR_RANGE"); }
  } else if (proposal.span) return result("MISSING_EVIDENCE", "SPAN_EVIDENCE_REQUIRED");
  if (doc.format === "pdf") return result("UNSUPPORTED_STRUCTURE", "PDF_ANNOTATION_ONLY");
  if (workspace.documents.findLast(item => item.document_id === doc.document_id)?.document_version !== doc.document_version)
    return result("HUMAN_REVIEW_REQUIRED", "STALE_DOCUMENT");
  const dependent = run.impacts.some(item => item.changeId === change.id &&
    item.kind === "INDIRECT_IMPACT" && item.documentId !== doc.document_id);
  return result(dependent ? "WARNING" : "VERIFIED", "CITATION_SCOPE_AND_REPLACEMENT",
    ...(dependent ? ["RELATED_DOCUMENT_CHECK"] : []));
}

export async function verifyIndependent(workspace: Workspace, proposal: Proposal, date: string, knownAt?: string) {
  const evidence = verifyProposal(workspace, proposal, date, knownAt);
  if (evidence.status !== "VERIFIED" && evidence.status !== "WARNING") return evidence;
  try {
    const valid = await Promise.all(proposal.patch.source_citations.map(citation => {
      const reg = workspace.regulations.find(item => item.version_id === citation.version_id)!;
      return verifyStoredQuote(reg, citation.path, citation.quote);
    }));
    return valid.every(Boolean) ? evidence : result("MISSING_EVIDENCE", "RAW_CITATION_MISMATCH");
  } catch {
    return result("MISSING_EVIDENCE", "RAW_CITATION_UNREADABLE");
  }
}

export async function verifyOutput(doc: DocumentVersion, segmentId: string, replacement: string, version: string, range?: EditRange) {
  const segment = doc.segments.find(item => item.segment_id === segmentId);
  if (!segment) throw new RegError(422, "INDEPENDENT_VERIFICATION_BLOCKED");
  const raw = await rewriteBytes(doc, segment, replacement, range);
  const revised = await parseDocument({ document_id: doc.document_id, document_version: version, title: doc.title,
    format: doc.format, jurisdiction: doc.jurisdiction, service: doc.service }, raw);
  if (revised.segments.length !== doc.segments.length || revised.segments.some((part, index) => {
    const prior = doc.segments[index];
    return part.segment_id !== prior.segment_id || part.location !== prior.location ||
      (part.segment_id === segmentId ? part.text !== replacement :
        part.content_hash !== prior.content_hash || canonical(part.heading_path) !== canonical(prior.heading_path));
  })) throw new RegError(422, "PRESERVATION_CHECK_FAILED");
  return revised;
}

export async function inspectProposal(workspace: Workspace, proposal: Proposal, date: string, knownAt?: string): Promise<Verification> {
  const evidence = await verifyIndependent(workspace, proposal, date, knownAt);
  if (evidence.status !== "VERIFIED" && evidence.status !== "WARNING") return evidence;
  const patch = proposal.patch;
  const doc = workspace.documents.find(item => item.document_version === patch.document_version)!;
  try {
    const span = proposal.span;
    await verifyOutput(doc, patch.segment_id, patch.proposed_text, "verification-preview", span ?
      { start: span.start_offset, end: span.end_offset, text: span.replacement_span } : undefined);
  } catch (error) {
    if (error instanceof RegError)
      return result("UNSUPPORTED_STRUCTURE", error.code);
    throw error;
  }
  return { ...evidence, findings: [...evidence.findings, "UNCHANGED_STRUCTURE"], retainedSegments: doc.segments.length - 1 };
}
