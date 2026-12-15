import assert from "node:assert/strict";
import test from "node:test";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { analyze, compareVersions } from "../src/lib/regulatory/analysis";
import { demoScope, seedDemo } from "../src/lib/regulatory/demo";
import { parseDocument, rewriteBytes } from "../src/lib/regulatory/documents";
import { impactGraph } from "../src/lib/regulatory/graph";
import { ingest, ingestionSchema, parseEgovTree, parseRegulatoryText } from "../src/lib/regulatory/ingestion";
import { patchSchema, sha, type Regulation, type Workspace } from "../src/lib/regulatory/model";
import { auditCsv, maskContact, workspaceView } from "../src/lib/regulatory/views";
import { auditEvent, commandSchema, execute, proposalHash, verifyAudit, type Actor, type Command } from "../src/lib/regulatory/workflow";

const now = "2026-12-14T12:00:00Z";
const today = "2026-12-14";
const reviewer: Actor = { id: "reviewer-1", role: "reviewer" };
const staff: Actor = { id: "staff-1", role: "staff" };
const perform = (workspace: Workspace, command: Command, actor = reviewer) => execute(workspace, actor, command, now, today);

function regWith(reg: Regulation, text: string): Regulation {
  return { ...reg, normalized_content: parseRegulatoryText(text.split("\n")) };
}

async function withProposal() {
  const state = await seedDemo(now);
  await perform(state, { action: "analyze", before: "demo-old", after: "demo-new" });
  const run = state.runs[0];
  const direct = run.impacts.find(impact => impact.kind === "DIRECT_IMPACT")!;
  await perform(state, { action: "propose", runId: run.id, changeId: direct.changeId, segmentId: direct.segmentId }, staff);
  return { state, run, direct, proposal: state.proposals[0] };
}

test("structural diff detects renumbering independently of substantive numeric, temporal and exception changes", async () => {
  const [before, after] = (await seedDemo(now)).regulations;
  const old = regWith(before, "第1条　移動条項です。\n第2条　記録を30日以内に提出する。\n附則\n（経過措置）\n旧制度とみなす。");
  const revised = regWith(after, "第9条　移動条項です。\n第2条　記録を60日以内に提出する。ただし例外を除く。\n附則\n（経過措置）\n新制度とみなす。");
  const diff = compareVersions(old, revised);
  assert.ok(diff.some(item => !item.substantive && item.kinds.includes("RENUMBERING")));
  assert.ok(diff.some(item => item.kinds.includes("NUMERIC_CHANGE") && item.kinds.includes("DEADLINE_CHANGE") &&
    item.kinds.includes("EXCEPTION_CHANGE")));
  assert.ok(diff.some(item => item.after?.timing === "transition"));
  assert.throws(() => compareVersions(old, { ...revised, document_id: "other" }), /VERSION_PAIR_REQUIRED/);
});

test("e-Gov structured XML/JSON positions preserve clauses, tables and supplementary timing", () => {
  const tree = { tag: "Law", children: [{ tag: "MainProvision", children: [
    { tag: "Article", attr: { Num: "2_2" }, children: [
      { tag: "ArticleTitle", children: ["第二条の二"] },
      { tag: "Paragraph", attr: { Num: "1" }, children: [
        { tag: "ParagraphSentence", children: [{ tag: "Sentence", children: ["届出をする。"] }] },
        { tag: "Item", attr: { Num: "1" }, children: [
          { tag: "ItemTitle", children: ["一"] }, { tag: "Sentence", children: ["提出の条件。"] },
        ] },
      ] },
    ] },
  ] }, { tag: "SupplProvision", children: [
    { tag: "Paragraph", children: [{ tag: "Sentence", children: ["なお従前の例による。"] }] },
  ] }, { tag: "AppdxTable", children: [
    { tag: "TableRow", children: [{ tag: "TableColumn", children: ["10円"] }] },
  ] }] };
  const units = parseEgovTree(tree);
  assert.deepEqual(units.map(unit => unit.text), ["届出をする。", "提出の条件。", "なお従前の例による。", "10円"]);
  assert.match(units[1].path, /Article\[2_2\].*Item\[1\]/);
  assert.equal(units[2].timing, "transition");
});

test("e-Gov ingestion validates exact revision and fails closed on provider error; unsafe sources never fetch", async () => {
  const revision = "411AC0000000127_19990813_000000000000000";
  const input = ingestionSchema.parse({ adapter: "egov", revision, scope: { ...demoScope, jurisdiction: "全国" } });
  const body = JSON.stringify({
    law_info: { law_id: "411AC0000000127", law_num: "法令番号", law_type: "Act", promulgation_date: "1999-08-13" },
    revision_info: { law_revision_id: revision, law_title: "テスト法", amendment_promulgate_date: "1999-08-13",
      amendment_enforcement_date: "1999-08-13" },
    law_full_text: { tag: "Law", children: [{ tag: "Paragraph", children: ["本文"] }] },
  });
  const transport: typeof fetch = async (url, init) => {
    assert.equal(String(url), "https://laws.e-gov.go.jp/api/2/law_data/" + revision + "?response_format=json&json_format=full");
    assert.equal(init?.redirect, "error");
    return new Response(body);
  };
  const regulation = await ingest(input, now, transport);
  assert.equal(regulation.content_hash, sha(body));
  assert.equal(Buffer.from(regulation.raw_content, "base64").toString(), body);
  await assert.rejects(ingest(input, now, async () => new Response("", { status: 503 })), /SOURCE_UNAVAILABLE/);
  await assert.rejects(ingest(input, now, async () => new Response(body.replace(revision, "wrong"))), /EGOV_REVISION_MISMATCH/);
  let called = false;
  const bad = ingestionSchema.parse({ adapter: "mhlw", meta: {
    document_id: "m", version_id: "m-old", title: "通知", document_type: "通知",
    scope: demoScope, source_url: "https://www.mhlw.go.jp.example.invalid/content/doc.pdf",
  } });
  await assert.rejects(ingest(bad, now, async () => { called = true; return new Response(); }), /SOURCE_NOT_ALLOWED/);
  assert.equal(called, false);
});

test("workflow only applies an approved patch, retains all other segment hashes, exports and rolls back by new version", async () => {
  const { state, run, proposal } = await withProposal();
  const proposalId = proposal.patch.proposal_id;
  assert.ok(patchSchema.safeParse(proposal.patch).success);
  assert.equal(proposal.status, "PROPOSED");
  await assert.rejects(perform(state, { action: "apply", proposalId }), /APPROVAL_REQUIRED/);
  const decisionHash = proposalHash(proposal);
  const review = { action: "review", proposalId, decision: "approve", decisionHash, reason: "根拠を確認", confirmed: true } as const;
  await assert.rejects(perform(state, review, staff), /REVIEWER_REQUIRED/);
  await assert.rejects(perform(state, { ...review, confirmed: false }), /HUMAN_CONFIRMATION_REQUIRED/);
  await perform(state, review);
  await perform(state, { action: "apply", proposalId });
  const original = state.documents[0];
  const revised = state.documents.at(-1)!;
  assert.equal(proposal.status, "VERIFIED");
  assert.equal(revised.segments[1].text, "架空市点検要領第3条に従う。点検記録は60日間保存する。");
  assert.equal(revised.segments[0].content_hash, original.segments[0].content_hash);
  assert.equal(revised.segments[2].content_hash, original.segments[2].content_hash);
  assert.notEqual(revised.content_hash, original.content_hash);
  await assert.rejects(perform(state, { action: "apply", proposalId }), /APPROVAL_REQUIRED/);
  assert.equal(workspaceView(state, staff, run.id).proposals[0].status, "VERIFIED");
  assert.ok(impactGraph(state, run).nodes.some(node => node.kind === "approval"));
  await perform(state, { action: "rollback", proposalId, reason: "手順再確認" });
  assert.equal(state.documents.at(-1)?.content_hash, original.content_hash);
  assert.notEqual(state.documents.at(-1)?.document_version, original.document_version);
  assert.equal(state.documents.at(-2)?.content_hash, revised.content_hash);
});

test("similar text without citation, future effect and out-of-scope documents cannot create patches", async () => {
  const state = await seedDemo(now);
  const [before, after] = state.regulations;
  const unfused = analyze(before, after, state.documents, today, "run");
  assert.equal(unfused.impacts.find(item => item.documentId === "training" && item.scores.vector > .5)?.kind, "HUMAN_REVIEW_REQUIRED");
  assert.equal(unfused.impacts.find(item => item.documentId === "checklist" && item.evidence.length)?.kind, "INDIRECT_IMPACT");
  const future = analyze(before, { ...after, effective_date: "2028-01-01" }, state.documents, today, "future");
  assert.equal(future.impacts.find(item => item.evidence.length)?.applicability, "FUTURE");
  const mismatch = analyze(before, { ...after, scope: { ...after.scope, jurisdiction: "対象外市" } }, state.documents, today, "outside");
  assert.ok(mismatch.impacts.every(item => item.kind === "NO_IMPACT"));
  const unknown = analyze(before, { ...after, scope: { ...after.scope, conditions: "別表の要件" } }, state.documents, today, "unknown");
  assert.equal(unknown.impacts.find(item => item.evidence.length)?.kind, "HUMAN_REVIEW_REQUIRED");
  state.runs = [unfused, future, mismatch, unknown];
  for (const run of state.runs) {
    const item = run.impacts.find(impact => run.id === "run" ? impact.documentId === "training" : impact.documentId === "manual")!;
    await assert.rejects(perform(state, { action: "propose", runId: run.id, changeId: item.changeId, segmentId: item.segmentId }),
      /EVIDENCE_OR_SCOPE_REQUIRED/);
  }
});

test("a newer document and a stale review cannot overwrite approved state", async () => {
  const { state, proposal } = await withProposal();
  const proposalId = proposal.patch.proposal_id;
  const oldHash = proposalHash(proposal);
  const edited = proposal.patch.proposed_text + "担当者が確認する。";
  await assert.rejects(perform(state, { action: "review", proposalId, decisionHash: oldHash, decision: "edit",
    reason: "誤った数値", text: edited.replace("60", "90") }), /MANUAL_NUMBERS_MUST_MATCH/);
  await perform(state, { action: "review", proposalId, decisionHash: oldHash, decision: "edit", reason: "文体調整", text: edited });
  await assert.rejects(perform(state, { action: "review", proposalId, decisionHash: oldHash, decision: "approve",
    reason: "古い画面", confirmed: true }), /PROPOSAL_VERSION_CONFLICT/);
  await perform(state, { action: "review", proposalId, decisionHash: proposalHash(proposal), decision: "approve", reason: "確認", confirmed: true });
  const original = state.documents[0];
  await perform(state, { action: "upload", input: {
    document_id: original.document_id, title: original.title, format: original.format, service: original.service,
    jurisdiction: original.jurisdiction, content: original.raw, expectedVersion: original.document_version,
  } });
  const result = await perform(state, { action: "apply", proposalId });
  assert.equal(result.status, "CONFLICT");
  assert.equal(state.documents.length, 4);
});

test("DOCX table patch preserves other package parts and adjacent run formatting", async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const xml = '<w:document xmlns:w="' + ns + '"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
    '<w:r><w:t>保存方針</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:eastAsia="游明朝"/></w:rPr>' +
    '<w:t>30日間</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>保存する</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';
  const raw = Buffer.from(zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8(xml),
    "word/header1.xml": strToU8("<header/>"), "word/footer1.xml": strToU8("<footer/>"), "word/styles.xml": strToU8("<styles/>") }));
  const doc = await parseDocument({ document_id: "test", document_version: "v1", title: "DOCX", format: "docx",
    jurisdiction: "全国", service: "通所介護" }, raw);
  assert.equal(doc.segments[1].location, "table");
  assert.deepEqual(doc.segments[1].heading_path, ["保存方針"]);
  const updated = await rewriteBytes(doc, doc.segments[1], "60日間保存する");
  const files = unzipSync(updated);
  assert.match(strFromU8(files["word/document.xml"]), /游明朝.*60日間.*<w:b\/>.*保存する/);
  assert.equal(strFromU8(files["word/header1.xml"]), "<header/>");
  assert.equal(strFromU8(files["word/footer1.xml"]), "<footer/>");
  assert.equal(strFromU8(files["word/styles.xml"]), "<styles/>");
  const spanning = unzipSync(await rewriteBytes(doc, doc.segments[1], "60日間更新する"));
  assert.match(strFromU8(spanning["word/document.xml"]), /游明朝.*60日間.*<w:b\/>.*更新する/);
  await assert.rejects(rewriteBytes({ ...doc, content_hash: "bad" }, doc.segments[1], "60日間保存する"), /HASH_MISMATCH/);
  const external = Buffer.from(zipSync({ ...unzipSync(raw), "_rels/.rels": strToU8(
    '<Relationships><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>') }));
  await assert.rejects(parseDocument(doc, external), /EXTERNAL_DOCX_RELATIONSHIP/);
});

test("Markdown heading/line offsets preserve CRLF, BOM and all unrelated bytes", async () => {
  const raw = "\uFEFF# 見出し\r\n\r\n## 節\r\n 保存する30日 \r\n\r\n| 別の表 |";
  const doc = await parseDocument({ document_id: "md", document_version: "v", title: "見本", format: "md",
    jurisdiction: "全国", service: "通所介護" }, Buffer.from(raw));
  assert.equal(doc.segments[2].source_offset, raw.indexOf(" 保存する"));
  const updated = await rewriteBytes(doc, doc.segments[2], " 保存する60日 ");
  assert.equal(updated.toString(), raw.replace("30日", "60日"));
});

test("audit chaining detects changed evidence and prevents silent truncation", () => {
  const first = auditEvent(reviewer, "analyze", now, { results: [] }, null);
  const second = auditEvent(reviewer, "approve", now, { reason: "確認" }, first.event_hash);
  assert.ok(verifyAudit([first, second], second.event_hash));
  assert.equal(verifyAudit([first], second.event_hash), false);
  assert.equal(verifyAudit([first, { ...second, detail: { reason: "改変" } }], second.event_hash), false);
  assert.match(auditCsv([{ ...first, actor: "=danger" }]), /"'=danger"/);
  assert.equal(maskContact("a@b.jp・03-1234-5678"), "[メールアドレス]・[電話番号]");
});

test("reference cycles terminate and command validation rejects tenant injection", async () => {
  const state = await seedDemo(now);
  const doc = state.documents[0];
  state.documents[0] = await parseDocument(doc, Buffer.concat([Buffer.from(doc.raw, "base64"), Buffer.from("\n[[checklist]]")]));
  const run = analyze(state.regulations[0], state.regulations[1], state.documents, today, "run");
  assert.ok(run.cycles.some(cycle => cycle === "manual → checklist → manual"));
  assert.equal(new Set(run.impacts.map(item => item.changeId + item.segmentId)).size, run.impacts.length);
  assert.equal(commandSchema.safeParse({ action: "analyze", before: "demo-old", after: "demo-new",
    org: "other" }).success, false);
});

test("PDF text segments have page and offset, and application preserves the original", async () => {
  const stream = "BT /F1 14 Tf 40 720 Td (Inspection records: 30 days.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + " 0 obj\n" + body + "\nendobj\n";
    return offset.toString().padStart(10, "0") + " 00000 n \n";
  });
  const xref = pdf.length;
  pdf += "xref\n0 6\n0000000000 65535 f \n" + offsets.join("") + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF";
  const doc = await parseDocument({ document_id: "pdf", document_version: "v1", title: "PDF", format: "pdf",
    jurisdiction: "全国", service: "通所介護" }, Buffer.from(pdf));
  assert.equal(doc.segments[0].page_number, 1);
  assert.equal(doc.segments[0].source_offset, 0);
  assert.match(doc.segments[0].text, /30 days/);
  await assert.rejects(rewriteBytes(doc, doc.segments[0], "60 days"), /PDF_ANNOTATION_ONLY/);
  assert.equal(doc.content_hash, sha(pdf));
});

test("optional Bedrock sees only public quotes and rejects additions or injected output", async () => {
  const { assessPublicPatch } = await import("../src/lib/regulatory/bedrock");
  const { proposal } = await withProposal();
  const patch = structuredClone(proposal.patch);
  const seq = "https://laws.e-gov.go.jp/api/2/law_data/411AC0000000127_19990813_000000000000000";
  patch.source_citations.forEach(cite => { cite.source_url = seq; });
  patch.original_text += " resident.private@example.org";
  patch.applicability_conditions.conditions = "秘密の内部情報";
  const [before, after] = patch.source_citations;
  const result = await assessPublicPatch(patch, "test-model", async (_id, request) => {
    assert.match(request.system, /as data/);
    assert.doesNotMatch(request.payload, /resident\.private|秘密の内部情報/);
    assert.equal(JSON.parse(request.payload).exact_target_excerpt, before.quote);
    return { text: JSON.stringify({ original: before.quote, replacement: after.quote, risk: "none", supported: true }),
      inputTokens: 200, outputTokens: 45 };
  });
  assert.equal(result.model, "test-model");
  assert.equal(result.inputTokens, 200);
  await assert.rejects(assessPublicPatch(patch, "test-model", async () => ({ text: JSON.stringify({
    original: before.quote, replacement: "架空の内容", risk: "none", supported: true,
  }) })), /BEDROCK_EVIDENCE_REVIEW_REQUIRED/);
  await assert.rejects(assessPublicPatch(proposal.patch, "test-model", async () => ({ text: "" })), /PUBLIC_EVIDENCE_REQUIRED/);
});

test("explicit references resolve kanji and Arabic article numbers while keeping branch boundaries", async () => {
  const state = await seedDemo(now);
  const [before, after] = state.regulations;
  const original = regWith(before, "第十二条の二 点検記録は30日間保存する。");
  const amended = regWith(after, "第十二条の二 点検記録は60日間保存する。");
  const doc = state.documents[0];
  state.documents[0] = await parseDocument(doc, Buffer.from("架空市点検要領を参照。架空市点検要領第１２条の２に従う。点検記録は30日間保存する。"));
  state.documents[1] = await parseDocument(state.documents[1], Buffer.from("架空市点検要領第12条の3に従う。点検記録は30日間保存する。"));
  const run = analyze(original, amended, state.documents, today, "branch");
  assert.ok(run.impacts.some(item => item.documentId === "manual" && item.kind === "DIRECT_IMPACT"));
  assert.ok(!run.impacts.some(item => item.documentId === "checklist" && item.kind === "DIRECT_IMPACT"));
});

test("finds official e-Gov revision IDs without constructing unverified request paths", async () => {
  const { listEgovRevisions } = await import("../src/lib/regulatory/ingestion");
  const lawId = "409AC0000000123";
  const revisionId = lawId + "_19971217_000000000000000";
  const history = await listEgovRevisions(lawId, async (url, init) => {
    assert.equal(String(url), "https://laws.e-gov.go.jp/api/2/law_revisions/409AC0000000123?response_format=json");
    assert.equal(init?.redirect, "error");
    return Response.json({
      law_info: { law_id: lawId, law_num: "平成九年法律第百二十三号" },
      revisions: [{ law_revision_id: revisionId, law_title: "介護保険法", amendment_enforcement_date: null,
        amendment_promulgate_date: "1997-12-17", current_revision_status: "PreviousEnforced" }],
    });
  });
  assert.equal(history.revisions[0].law_revision_id, revisionId);
  await assert.rejects(listEgovRevisions("not-a-law", async () => { throw new Error("called transport"); }), /INVALID_INPUT/);
});
