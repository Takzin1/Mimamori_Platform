import { canView } from "./access";
import { canonical, sha, type Change, type DocumentVersion, type Segment } from "./model";
import { describeText } from "./obligations";
import { maskContact } from "./privacy";
import { normalizeTerm } from "./terminology";
import type { Actor } from "./workflow";

const conditional = /場合|ただし|を除く|に限|にかかわらず|経過措置|例外/;
const groupVerb = (value: string) => /保存|保管/.test(value) ? "保存" : value;
function values(text: string) {
  const record = describeText(text);
  if (record.numeric.length !== 1 || !record.object?.quote || !record.predicate?.quote) return null;
  const { quantity, unit, operator, evidence } = record.numeric[0];
  if (!unit) return null;
  return { object: normalizeTerm(record.object.quote), verb: groupVerb(record.predicate.quote),
    value: normalizeTerm(quantity + unit + (operator ?? "")), unit: normalizeTerm(unit), quote: evidence.quote };
}

type Status = "CONTRADICTION" | "POSSIBLE" | "DIFFERENT_SCOPE" | "REFERENCE_CHANGED" | "CONFIRMED_CONSISTENT" | "UNDETERMINED";
export function compareRelatedDocuments(id: string, selected: Segment, docs: DocumentVersion[], change: Change, actor: Actor) {
  const current = docs.find(doc => doc.document_id === id);
  const old = values(change.before?.text ?? "");
  const next = values(change.after?.text ?? "");
  if (!current || !canView(actor, id)) return [];
  const findings = [];
  for (const other of docs.filter(doc => doc.document_id !== id && canView(actor, doc.document_id))) {
    for (const segment of other.segments) {
      const explicitLink = selected.cross_references.includes(other.document_id) || segment.cross_references.includes(id);
      const actual = values(segment.text);
      const comparable = old && next && actual && old.object === actual.object && old.verb === actual.verb;
      if (!explicitLink && !comparable) continue;
      const otherScope = current.jurisdiction !== other.jurisdiction || current.service !== other.service;
      const uncertain = conditional.test(segment.text) || conditional.test(selected.text) || conditional.test(change.after?.text ?? "") ||
        segment.heading_path.some(heading => conditional.test(heading));
      const status: Status = otherScope ? "DIFFERENT_SCOPE" :
        explicitLink && change.kinds.includes("REFERENCE_CHANGE") ? "REFERENCE_CHANGED" :
        !comparable || actual.unit !== next.unit ? "UNDETERMINED" :
        uncertain ? "POSSIBLE" : actual.value === next.value ? "CONFIRMED_CONSISTENT" :
        actual.value === old.value ? "CONTRADICTION" : "POSSIBLE";
      const limited = actor.grants?.[other.document_id] === "view";
      const quote = segment.text.slice(0, 240);
      findings.push({ id: "v4-" + sha(canonical([change.id, other.document_version, segment.segment_id])).slice(0, 22), status,
        documentId: other.document_id, title: limited ? maskContact(other.title) : other.title, documentVersion: other.document_version,
        page: segment.page_number, paragraph: segment.paragraph_index + 1, hash: segment.content_hash,
        segmentId: segment.segment_id, quote: limited ? maskContact(quote) : quote });
      if (findings.length >= 30) return findings;
    }
  }
  return findings;
}
