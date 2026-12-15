import { z } from "zod";
import { canonical, id, RegError, sha, type DocumentVersion, type Segment } from "./model";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const literal = z.string().max(8000).refine(value => value.isWellFormed() && !/[\r\n\x00-\x08\x0B\x0C\x0E-\x1F]/.test(value));
export const spanSchema = z.object({
  patch_id: id, document_id: id, document_version: id, segment_id: id,
  start_offset: z.number().int().min(0).max(8000), end_offset: z.number().int().min(0).max(8000),
  offset_encoding: z.literal("UTF16_SEGMENT"), original_span: literal, replacement_span: literal,
  original_span_hash: digest, expected_document_hash: digest,
  evidence_ids: z.array(id).min(1).max(24), change_reason: z.string().min(1).max(1500),
  applicability: z.literal("MATCH"),
}).strict();
export type SpanPatch = z.infer<typeof spanSchema>;
export type EditRange = { start: number; end: number; text: string };

const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

export function graphemeRange(before: string, after: string): EditRange {
  const left = Array.from(graphemes.segment(before), part => part.segment);
  const right = Array.from(graphemes.segment(after), part => part.segment);
  let prefix = 0, suffix = 0;
  while (prefix < left.length && left[prefix] === right[prefix]) prefix++;
  while (suffix < left.length - prefix && suffix < right.length - prefix &&
    left[left.length - suffix - 1] === right[right.length - suffix - 1]) suffix++;
  return { start: left.slice(0, prefix).join("").length, end: left.slice(0, left.length - suffix).join("").length,
    text: right.slice(prefix, right.length - suffix).join("") };
}

export function makeSpan(patchId: string, doc: DocumentVersion, segment: Segment, replacement: string,
  evidenceIds: string[], reason: string) {
  const { start, end, text } = graphemeRange(segment.text, replacement);
  const original = segment.text.slice(start, end);
  return spanSchema.parse({ patch_id: patchId, document_id: doc.document_id, document_version: doc.document_version,
    segment_id: segment.segment_id, start_offset: start, end_offset: end, offset_encoding: "UTF16_SEGMENT",
    original_span: original, replacement_span: text, original_span_hash: sha(original), expected_document_hash: doc.content_hash,
    evidence_ids: evidenceIds, change_reason: reason, applicability: "MATCH" });
}

export function checkSpan(patch: SpanPatch, doc: DocumentVersion, segment: Segment, expected: string, evidenceIds: string[]): EditRange {
  if (!spanSchema.safeParse(patch).success || patch.document_id !== doc.document_id || patch.document_version !== doc.document_version ||
    patch.segment_id !== segment.segment_id || patch.expected_document_hash !== doc.content_hash ||
    canonical(patch.evidence_ids) !== canonical(evidenceIds)) throw new RegError(409, "SPAN_HASH_OR_SCOPE_MISMATCH");
  const { start_offset: start, end_offset: end, replacement_span: text } = patch;
  const original = segment.text.slice(start, end);
  if (start > end || end > segment.text.length || original !== patch.original_span || sha(original) !== patch.original_span_hash ||
    original === text || segment.text.slice(0, start) + text + segment.text.slice(end) !== expected ||
    canonical(graphemeRange(segment.text, expected)) !== canonical({ start, end, text }))
    throw new RegError(422, "SPAN_RANGE_MISMATCH");
  return { start, end, text };
}

export function overlaps(a: SpanPatch, b: SpanPatch) {
  return a.document_id === b.document_id && a.document_version === b.document_version && a.segment_id === b.segment_id &&
    (a.start_offset === a.end_offset || b.start_offset === b.end_offset
      ? Math.max(a.start_offset, b.start_offset) <= Math.min(a.end_offset, b.end_offset)
      : Math.max(a.start_offset, b.start_offset) < Math.min(a.end_offset, b.end_offset));
}
