import { parseDocument } from "./documents";
import { parseRegulatoryText } from "./ingestion";
import { emptyWorkspace, sha, type Regulation } from "./model";

export const demoBefore = "第3条　点検記録は30日間保存する。\n附則\nこの要領は施行日から適用する。";
export const demoAfter = "第3条　点検記録は60日間保存する。\n附則\nこの要領は施行日から適用する。";
export const demoScope = { jurisdiction: "架空市", services: ["通所介護"], conditions: "" };
export const demoDocs = [
  { id: "manual", title: "点検業務マニュアル", text: "# 日常点検\n\n架空市点検要領第3条に従う。点検記録は30日間保存する。\n連絡先は所定の台帳を参照する。" },
  { id: "checklist", title: "月次チェックリスト", text: "# 月次確認\n\n記録の確認は [[manual]] を参照する。\n備品の在庫を確認する。" },
  { id: "training", title: "研修記録手順", text: "# 研修\n\n研修記録は30日間保存する。\n印刷用紙は事務室で管理する。" },
];

export async function seedDemo(now: string) {
  const workspace = emptyWorkspace();
  workspace.regulations = [demoBefore, demoAfter].map((text, index): Regulation => ({
    document_id: "synthetic-inspection", title: "架空市点検要領", law_number: null, source: "synthetic",
    source_url: null, jurisdiction: demoScope.jurisdiction, document_type: "架空の運営要領",
    promulgation_date: null, publication_date: null, effective_date: index ? "2025-04-01" : "2024-04-01",
    retrieved_at: now, registered_at: now, version_id: index ? "demo-new" : "demo-old", content_hash: sha(text),
    raw_content: text, raw_encoding: "utf8", normalized_content: parseRegulatoryText(text.split("\n")),
    parser_version: "structural-upload/1", scope: demoScope,
  }));
  workspace.documents = await Promise.all(demoDocs.map(doc => parseDocument({
    document_id: doc.id, registered_at: now, document_version: doc.id + "-v1", title: doc.title, format: "md",
    jurisdiction: demoScope.jurisdiction, service: demoScope.services[0],
  }, Buffer.from(doc.text))));
  return workspace;
}

export async function seedWorkspaceDemo(now: string) {
  const workspace = await seedDemo(now);
  workspace.documents.push(await parseDocument({
    document_id: "shortcut", document_version: "shortcut-v1", title: "職員向けの条項早見表", format: "md",
    jurisdiction: demoScope.jurisdiction, service: demoScope.services[0], registered_at: now,
  }, Buffer.from("# 参照先\n\n架空市点検要領 第３条の保存期間を、最新版で確認する。")));
  return workspace;
}
