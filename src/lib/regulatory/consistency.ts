import { canonical, sha, type DocumentVersion } from "./model";
import { describeText } from "./obligations";
import { normalizeTerm } from "./terminology";

const actions: Record<string, string> = { 保存: "保存", 保管: "保存", 人員: "配置", 配置: "配置", 置く: "配置" };
const conditionPattern = /ただし|場合|とき|例外|対象外|を除く|に限る|に限り|暫定|経過措置/;
const fields = [
  { key: "LEGAL_VERSION", pattern: /(?:法令|制度)(?:の)?(?:参照|適用)版[：:]\s*([A-Za-z0-9０-９_.-]{1,60})/ },
  { key: "RESPONSIBLE_PERSON", pattern: /(?:担当者|責任者)[：:]\s*([^、。，.\r\n]{1,35})/ },
  { key: "PROCEDURE", pattern: /(?:手順|処理方法)[：:]\s*([^、。，.\r\n]{1,60})/ },
] as const;
export type ConsistencyKind = "QUANTITY" | typeof fields[number]["key"];
type Position = { documentId: string; version: string; segmentId: string; line: number; page: number | null;
  sourceOffset: number; evidenceHash: string; quote: string; value: string };
export interface ConsistencyFinding {
  id: string;
  kind: ConsistencyKind;
  subject: string;
  action: string;
  service: string;
  status: "HUMAN_REVIEW_REQUIRED";
  reason: string;
  positions: Position[];
}

export function crossDocumentConsistency(documents: DocumentVersion[]) {
  const groups = new Map<string, { kind: ConsistencyKind; subject: string; action: string; service: string; records: Position[] }>();
  const inspectedLimit = 6000;
  let inspected = 0;
  for (const doc of documents) {
    if (!doc.service || !doc.jurisdiction) continue;
    for (const segment of doc.segments) {
      if (inspected++ >= inspectedLimit) break;
      const text = segment.text;
      const slots = describeText(text);
      // Conditional values are kept separate rather than conflating two operating regimes.
      if (conditionPattern.test(text) || segment.heading_path.some(part => conditionPattern.test(part))) continue;
      const topic = slots.object?.quote ?? segment.heading_path.at(-1);
      if (!topic || !normalizeTerm(topic) || topic.length > 60) continue;
      const predicate = slots.predicate?.quote;
      const verb = predicate ? actions[predicate] ?? predicate : "";
      const values: { kind: ConsistencyKind; action: string; quote: string; value: string }[] = [];
      if (verb && slots.numeric.length === 1 && slots.numeric[0].unit) {
        const numeric = slots.numeric[0];
        values.push({ kind: "QUANTITY", action: verb, quote: numeric.evidence.quote,
          value: normalizeTerm(numeric.quantity + numeric.unit + (numeric.operator ?? "")) });
      }
      for (const field of fields) {
        const match = text.match(field.pattern);
        if (match) values.push({ kind: field.key, action: field.key, quote: match[0], value: normalizeTerm(match[1].trim()) });
      }
      for (const value of values) {
        const key = canonical([doc.jurisdiction, doc.service, normalizeTerm(topic), value.kind, value.action]);
        const found = groups.get(key) ?? { kind: value.kind, subject: topic, action: value.action, service: doc.service, records: [] };
        if (found.records.length < 30) found.records.push({ documentId: doc.document_id, version: doc.document_version,
          segmentId: segment.segment_id, line: segment.paragraph_index + 1, page: segment.page_number,
          sourceOffset: segment.source_offset, evidenceHash: segment.content_hash, quote: value.quote, value: value.value });
        groups.set(key, found);
      }
    }
  }
  const findings: ConsistencyFinding[] = [];
  for (const [key, group] of groups) {
    if (findings.length >= 100) break;
    const { records, ...fields } = group;
    if (!records.some(first => records.some(second => first.documentId !== second.documentId && first.value !== second.value))) continue;
    findings.push({ id: "cons-" + sha(key).slice(0, 20), ...fields, status: "HUMAN_REVIEW_REQUIRED",
      reason: "同じ地域・サービスで対象と行為の記述が重なり、値に違いがあります。対象範囲や例外を確認してください。",
      positions: records });
  }
  return findings;
}
