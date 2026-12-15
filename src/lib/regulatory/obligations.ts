import { canonical, sha, type Regulation, type Unit } from "./model";

export const COMPILER_VERSION = "ja-obligations/1";

export interface Span {
  start: number;
  end: number;
  quote: string;
}
export type Modality = "DUTY" | "PROHIBITION" | "EFFORT" | "PERMISSION" | "RECOMMENDATION" | "EXCEPTION" | "UNKNOWN";
export interface NumericConstraint {
  evidence: Span;
  quantity: string;
  unit: string | null;
  operator: string | null;
}
export interface Obligation {
  obligation_id: string;
  source_document_id: string;
  source_version: string;
  article_reference: string;
  source_url: string | null;
  exact_source_text: string;
  evidence_hash: string;
  compiler_version: string;
  obligated_entity: Span | null;
  regulated_action: Span | null;
  regulated_object: Span | null;
  obligation_type: Modality;
  modality_evidence: Span | null;
  applicability_conditions: { registered: Regulation["scope"]; quoted: Span[] };
  numeric_constraints: NumericConstraint[];
  units: string[];
  deadline: Span | null;
  effective_period: { effective: string | null; from: string | null; until: string | null; transitionFrom: string | null; transitionUntil: string | null };
  exceptions: Span[];
  delegated_rules: Span[];
  referenced_provisions: Span[];
  extraction_status: "EXTRACTED" | "UNKNOWN" | "HUMAN_REVIEW_REQUIRED";
  issues: string[];
}

const actor = /[\p{Script=Han}ぁ-んァ-ヶ]{0,26}(?:事業者|管理者|施設長|従業者|職員|看護職員|管理栄養士|栄養士|利用者|担当者)(?=は|が)/gu;
const action = /保存|保管|記録|提出|報告|連絡|通知|掲示|掲載|交付|説明|同意|配置|確保|備蓄|点検|研修|開催|実施|算定|整備|徴収|委託|作成|設置|提供|確認/g;
const rules: [Modality, RegExp][] = [
  ["PROHIBITION", /(?:てはならない|てはならず|であってはならない|してはならない|しないものとする|禁止する)(?:こと)?(?=[。；;\n、]|$)/g],
  ["EFFORT", /(?:努めなければならない|努めるものとする|よう努める|努めること)(?:こと)?(?=[。；;\n、]|$)/g],
  ["DUTY", /(?:しなければならない|なければならない|するものとする|を要する|義務を負う)(?:こと)?(?=[。；;\n、]|$)/g],
  ["PERMISSION", /(?:することができる|してもよい|許容する)(?=[。；;\n、]|$)/g],
  ["RECOMMENDATION", /(?:が望ましい|することを推奨する)(?=[。；;\n、]|$)/g],
  ["EXCEPTION", /(?:この限りでない|適用しない|を除く)(?=[。；;\n、]|$)/g],
];
const quantity = /([0-9０-９]+(?:[.,．，][0-9０-９]+)*|[〇零一二三四五六七八九十百千万億]+)[\t 　]*(?:(営業日|暦日|[か箇ヶケ]月|年間|年度|年|月|日間|日|時間|分間|分|秒|円|人|名|割|[％%]|回|件|単位|リットル|L|枚)[\t 　]*(以上|以下|未満|以内|超|まで)?|(以上|以下|未満|以内|超))/g;
const conditional = /(?:ただし[、,]?|例外として|にかかわらず)[^。\n]*|[^。；;\n、]{2,95}(?:場合に限り|ときに限り|を除く|に限る)/g;
const references = /第[〇零一二三四五六七八九十百千万0-9０-９]+条(?:の[〇零一二三四五六七八九十百千万0-9０-９]+)*(?:第[一二三四五六七八九十0-9０-９]+[項号])*/g;
const delegation = /(?:条例|規則|厚生労働省令|政令|告示|市町村|都道府県)[^。\n、]{0,60}(?:定める|委任する|による)/g;
const deadlines = /(?:[0-9０-９]{1,4}年[0-9０-９]{1,2}月[0-9０-９]{1,2}日|(?:令和|平成)[元一二三四五六七八九十百0-9０-９]+年[一二三四五六七八九十0-9０-９]+月[一二三四五六七八九十0-9０-９]+日|(?:翌月|月末|年度末|[〇零一二三四五六七八九十百0-9０-９]+(?:営業日|日|時(?:間)?|[か箇ヶケ]?月|年))(?:以内|まで|までに))/g;
const span = (text: string, start: number, end: number): Span => ({ start, end, quote: text.slice(start, end) });
const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(m => span(text, m.index!, m.index! + m[0].length));

export function regulatoryQuantities(text: string): NumericConstraint[] {
  return [...text.matchAll(quantity)].map(match => ({
    evidence: span(text, match.index!, match.index! + match[0].length),
    quantity: match[1], unit: match[2] ?? null, operator: match[3] ?? match[4] ?? null,
  }));
}

export function describeText(text: string) {
  const modalities = rules.flatMap(([kind, pattern]) => matches(text, pattern).map(evidence => ({ kind, evidence })))
    .sort((a, b) => a.evidence.start - b.evidence.start || b.evidence.quote.length - a.evidence.quote.length)
    .reduce<{ kind: Modality; evidence: Span }[]>((items, current) => {
      if (!items.some(item => item.evidence.end > current.evidence.start && item.evidence.start < current.evidence.end))
        items.push(current);
      return items;
    }, []);
  const actionHints = matches(text, action);
  // Prefer the predicate nearest the modality, falling back to operational wording without an obligation assertion.
  const operative = modalities.find(item => item.kind !== "EXCEPTION");
  const predicate = operative ? actionHints.findLast(item => item.start < operative.evidence.end) ?? null : actionHints.at(-1) ?? null;
  const start = Math.max(text.lastIndexOf("。", (predicate?.start ?? text.length) - 1) + 1, 0);
  const lead = text.slice(start, predicate?.start ?? text.length);
  const entities = matches(lead, actor);
  const entity = entities[0];
  const direct = /([\p{L}][\p{L}\p{N}・（）()ー]{1,35}?)(?:の保存期間|の保管期間|の提出期限)?(?:を|は|に|の上限)(?=[^。\n]*)/gu;
  const objects = [...lead.matchAll(direct)].filter(match => !entity || match.index >= entity.end);
  const object = objects.find(item => !/^(原則|場合|とき|これ|者|所定)$/.test(item[1]));
  const objectSpan = object ? span(text, start + object.index!, start + object.index! + object[1].length) : null;
  return {
    modalities, predicate, actions: actionHints,
    entity: entity ? span(text, start + entity.start, start + entity.end) : null,
    object: objectSpan, numeric: regulatoryQuantities(text), deadlines: matches(text, deadlines),
    conditions: matches(text, conditional), refs: matches(text, references), delegation: matches(text, delegation),
  };
}

function evidenceHash(regulation: Regulation, unit: Unit) {
  return sha(canonical([regulation.document_id, regulation.version_id, regulation.content_hash, unit.path, 0, unit.text]));
}

export function compileObligation(regulation: Regulation, unit: Unit): Obligation {
  const text = unit.text;
  const slots = describeText(text);
  const primary = slots.modalities.find(item => item.kind !== "EXCEPTION") ?? slots.modalities[0];
  const issues = [
    ...(slots.modalities.filter(item => item.kind !== "EXCEPTION").length > 1 ? ["MULTIPLE_PREDICATES"] : []),
    ...(slots.conditions.length ? ["CONDITION_REQUIRES_INTERPRETATION"] : []),
    ...(unit.timing !== "main" ? ["NON_MAIN_PROVISION"] : []),
    ...(!regulation.effective_date ? ["EFFECTIVE_DATE_UNKNOWN"] : []),
    ...(!primary ? ["MODALITY_NOT_EVIDENCED"] : []),
  ];
  const hash = evidenceHash(regulation, unit);
  return {
    obligation_id: "obl-" + hash.slice(0, 40), source_document_id: regulation.document_id,
    source_version: regulation.version_id, article_reference: unit.path, source_url: regulation.source_url,
    exact_source_text: text, evidence_hash: hash, compiler_version: COMPILER_VERSION,
    obligated_entity: slots.entity, regulated_action: slots.predicate, regulated_object: slots.object,
    obligation_type: primary?.kind ?? "UNKNOWN", modality_evidence: primary?.evidence ?? null,
    applicability_conditions: { registered: structuredClone(regulation.scope), quoted: slots.conditions },
    numeric_constraints: slots.numeric,
    units: [...new Set(slots.numeric.flatMap(item => item.unit ? [item.unit] : []))],
    deadline: slots.deadlines.length === 1 ? slots.deadlines[0] : null,
    effective_period: { effective: regulation.effective_date, from: regulation.temporal?.applicationFrom ?? null,
      until: regulation.temporal?.applicationUntil ?? null, transitionFrom: regulation.temporal?.transitionFrom ?? null,
      transitionUntil: regulation.temporal?.transitionUntil ?? null },
    exceptions: slots.conditions.filter(item => /ただし|除く|例外|にかかわらず/.test(item.quote)),
    delegated_rules: slots.delegation, referenced_provisions: slots.refs,
    extraction_status: !primary ? "UNKNOWN" : issues.length || (!slots.predicate && primary.kind !== "EXCEPTION")
      ? "HUMAN_REVIEW_REQUIRED" : "EXTRACTED",
    issues,
  };
}

export function validateObligation(regulation: Regulation, unit: Unit, result: Obligation) {
  // Recompilation also binds field types, dates and parsed quantities to their original spans.
  if (!regulation.normalized_content.some(value => value.path === unit.path && value.text === unit.text)) return false;
  const spans = [result.obligated_entity, result.regulated_action, result.regulated_object, result.modality_evidence,
    result.deadline, ...result.applicability_conditions.quoted, ...result.exceptions, ...result.delegated_rules,
    ...result.referenced_provisions, ...result.numeric_constraints.map(item => item.evidence)].filter((value): value is Span => value !== null);
  return spans.every(value => value.start >= 0 && value.end > value.start && unit.text.slice(value.start, value.end) === value.quote) &&
    canonical(result) === canonical(compileObligation(regulation, unit));
}
