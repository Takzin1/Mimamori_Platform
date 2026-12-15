import publicData from "./public.json";
import holdout from "./holdout.json";
import { parseDocument } from "../../src/lib/regulatory/documents";
import { parseRegulatoryText } from "../../src/lib/regulatory/ingestion";
import { sha, type DocumentVersion, type Regulation, type Unit } from "../../src/lib/regulatory/model";

export const now = "2026-12-14T15:00:00.000Z";
export const on = now.slice(0, 10);
export type Input = {
  id: string; before: Regulation; after: Regulation; documents: DocumentVersion[]; positives: string[]; expectedEdit?: string;
};
export const law = (meta: Pick<Regulation, "document_id" | "version_id" | "title">, raw: string, effective: string | null,
  service: string, units = parseRegulatoryText(raw.split("\n"))): Regulation => ({
  ...meta, source: "synthetic", law_number: null, source_url: null, jurisdiction: "全国",
  document_type: "評価用", promulgation_date: null, publication_date: null, effective_date: effective,
  retrieved_at: now, content_hash: sha(raw), raw_content: raw, raw_encoding: "utf8", normalized_content: units,
  parser_version: "structural-upload/1", scope: { jurisdiction: "全国", services: [service], conditions: "" },
});

export const document = (key: string, title: string, text: string, service: string, version = key + "-v1") =>
  parseDocument({ document_id: key, document_version: version, title, format: "txt", jurisdiction: "東京都", service }, Buffer.from(text));

export async function syntheticInputs(): Promise<Input[]> {
  return Promise.all(holdout.map(async fixture => {
    const title = "仮想記録要領";
    const before = law({ document_id: "synthetic-" + fixture.id, version_id: "old", title },
      "第3条　" + fixture.term, "2024-01-01", "通所介護");
    const after = law({ document_id: before.document_id, version_id: "latest", title },
      "第" + (fixture.renumber ? "7" : "3") + "条　" + fixture.replacement,
      fixture.unknown ? null : fixture.effective ?? "2025-04-01", "通所介護");
    if (fixture.until || fixture.transition) after.temporal = {
      applicationFrom: null, applicationUntil: fixture.until ?? null,
      transitionFrom: fixture.transition ? "2025-04-01" : null, transitionUntil: fixture.transition ? "2027-04-01" : null,
      evidence: "時期の検証用に人手で設定した架空の条件",
    };
    const heading = title + "第3条に従う。";
    const docs = await Promise.all([
      document("main", "業務マニュアル", heading + fixture.term + "\n備品台帳は別に管理する。",
        fixture.outside ? "訪問介護" : "通所介護"),
      document("other", "別業務の手引", fixture.unrelated, "通所介護"),
      document("linked", "点検手順", fixture.link ? "手順は [[main]] を参照する。" : "施錠を確認する。", "通所介護"),
    ]);
    return { id: fixture.id, before, after, documents: docs,
      positives: fixture.expect === "NO_IMPACT" ? [] : ["main", ...(fixture.link ? ["linked"] : [])],
      expectedEdit: fixture.expect === "DIRECT_IMPACT" ? heading + fixture.replacement : undefined };
  }));
}

export async function publicInputs(): Promise<Input[]> {
  const documents = await Promise.all(publicData.documents.map(doc =>
    document("mhlw-" + doc.id, doc.title, doc.excerpt, doc.service)));
  return publicData.queries.map(item => {
    const [before, after] = publicData.regulations.map((meta, index) => {
      const unit = (index ? item.after : item.before) as Unit | null;
      return { ...law(meta, unit?.text ?? "", meta.effective_date, item.service, unit ? [unit] : []),
        law_number: meta.law_number, source_url: meta.source_url, source: "egov" as const,
        content_hash: meta.content_hash, parser_version: meta.parser_version };
    });
    return { id: item.id, before, after, documents,
      positives: Object.entries(item.labels).filter(([, label]) => label !== "NO_IMPACT").map(([id]) => "mhlw-" + id) };
  });
}
