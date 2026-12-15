import { canonical, sha } from "./model";

type Relation = "ORTHOGRAPHY" | "OFFICIAL_ALIAS" | "RELATED";
export interface TermEntry {
  id: string;
  label: string;
  variants: string[];
  relation: Relation;
  scope: { lawId?: string; services?: string[] };
  source: string;
  version: string;
}

const standards = "https://laws.e-gov.go.jp/law/411M50000100037";
const notice = "https://www.mhlw.go.jp/content/12300000/001227935.pdf";
const reform = "https://www.mhlw.go.jp/stf/newpage_38790.html";
export const regulatoryTerms: readonly TermEntry[] = [
  { id: "home-service-standards", label: "指定居宅サービス等の事業の人員、設備及び運営に関する基準",
    variants: ["居宅基準"], relation: "OFFICIAL_ALIAS", scope: { lawId: "411M50000100037" }, source: notice, version: "2026-12-14.1" },
  { id: "retention", label: "保存", variants: ["保管", "保有期間", "保存年限"], relation: "RELATED", scope: {},
    source: standards, version: "2026-12-14.1" },
  { id: "service-continuity", label: "業務継続計画", variants: ["BCP"], relation: "OFFICIAL_ALIAS", scope: {},
    source: "https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/hukushi_kaigo/kaigo_koureisha/kaigogyoumukeizoku.html",
    version: "2026-12-14.1" },
  { id: "staffing", label: "人員配置", variants: ["人員基準", "従業者の員数", "配置基準"],
    relation: "RELATED", scope: {}, source: standards, version: "2026-12-14.1" },
  { id: "day-care", label: "通所介護", variants: ["デイサービス"], relation: "RELATED", scope: { services: ["通所介護"] },
    source: standards, version: "2026-12-14.1" },
  { id: "short-life", label: "短期入所生活介護", variants: ["ショートステイ"], relation: "RELATED",
    scope: { services: ["短期入所生活介護"] }, source: standards, version: "2026-12-14.1" },
  { id: "fee", label: "介護報酬", variants: ["介護給付費", "報酬告示"], relation: "RELATED", scope: {},
    source: reform, version: "2026-12-14.1" },
  { id: "training", label: "研修", variants: ["職員研修", "研修の実施"], relation: "RELATED", scope: {},
    source: standards, version: "2026-12-14.1" },
  { id: "committee", label: "委員会", variants: ["委員会の開催"], relation: "RELATED", scope: {},
    source: standards, version: "2026-12-14.1" },
  { id: "drill", label: "訓練", variants: ["防災訓練", "避難訓練"], relation: "RELATED", scope: {},
    source: standards, version: "2026-12-14.1" },
];

export const DICTIONARY_VERSION = "ja-care/" + sha(canonical(regulatoryTerms)).slice(0, 16);
export const normalizeTerm = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\s　]/g, "");

export function scopedTerms(lawId: string, service: string) {
  return regulatoryTerms.filter(term => (!term.scope.lawId || term.scope.lawId === lawId) &&
    (!term.scope.services || term.scope.services.includes(service)));
}

export function termMatches(text: string, terms: readonly TermEntry[]) {
  const normalized = normalizeTerm(text);
  return terms.filter(term => [term.label, ...term.variants].some(value => normalized.includes(normalizeTerm(value))));
}

export function referenceAliases(lawId: string) {
  return regulatoryTerms.filter(term => term.scope.lawId === lawId && term.relation === "OFFICIAL_ALIAS")
    .flatMap(term => term.variants.map(label => ({ label, id: term.id, source: term.source })));
}
