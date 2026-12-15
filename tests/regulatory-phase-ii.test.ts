import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { requireDocument, scopedWorkspace } from "../src/lib/regulatory/access";
import { analyze, DifferentialCache } from "../src/lib/regulatory/analysis";
import { seedDemo, demoScope } from "../src/lib/regulatory/demo";
import { issueDownload, verifyDownload } from "../src/lib/regulatory/download";
import { parseDocument, rewriteBytes } from "../src/lib/regulatory/documents";
import { canonical, sha, type Workspace } from "../src/lib/regulatory/model";
import { pollWatch, registerWatch, watchView } from "../src/lib/regulatory/monitor";
import { assessOverlay, FixtureOverlayAdapter, type OverlayRule } from "../src/lib/regulatory/overlay";
import { simulate } from "../src/lib/regulatory/simulation";
import { regulationAt, timeline } from "../src/lib/regulatory/temporal";
import { inspectProposal, verifyIndependent, verifyProposal } from "../src/lib/regulatory/verification";
import { auditMetadata, maskContact, workspaceView } from "../src/lib/regulatory/views";
import { auditEvent, execute, proposalHash, type Actor, type Command } from "../src/lib/regulatory/workflow";

const now = "2026-12-14T15:00:00Z";
const day = "2026-12-14";
const admin: Actor = { id: "admin", role: "reviewer" };
const editor: Actor = { id: "editor", role: "editor", grants: { manual: "edit" }, tenant: "test-org" };
const reviewer: Actor = { id: "reviewer", role: "reviewer", grants: { manual: "approve" }, tenant: "test-org" };
const viewer: Actor = { id: "viewer", role: "viewer", grants: { checklist: "view" }, tenant: "test-org" };
const use = (state: Workspace, actor: Actor, command: Command) => execute(state, actor, command, now, day);

async function makeProposal(state: Workspace, writer: Actor = editor) {
  await use(state, writer, { action: "analyze", before: "demo-old", after: "demo-new" });
  const run = state.runs.at(-1)!;
  const impact = run.impacts.find(item => item.kind === "DIRECT_IMPACT")!;
  await use(state, writer, { action: "propose", runId: run.id, changeId: impact.changeId, segmentId: impact.segmentId });
  return state.proposals.at(-1)!;
}

test("ACL filters historical runs, projections, proposal lookup, masks evidence and separates roles", async () => {
  const state = await seedDemo(now);
  const privateRun = await makeProposal(state, admin);
  assert.equal(workspaceView(state, viewer).run, null);
  assert.deepEqual(scopedWorkspace(state, viewer).documents.map(doc => doc.document_id), ["checklist"]);
  assert.equal(workspaceView(state, viewer).proposals.length, 0);
  assert.throws(() => requireDocument(viewer, "manual", "view"), /NOT_FOUND/);
  assert.throws(() => requireDocument(viewer, "checklist", "approve"), /DOCUMENT_PERMISSION_REQUIRED/);
  await assert.rejects(use(state, viewer, { action: "analyze", before: "demo-old", after: "demo-new" }), /EDITOR_REQUIRED/);
  const command = { action: "review", decision: "approve", proposalId: privateRun.patch.proposal_id,
    reason: "根拠の照合", decisionHash: proposalHash(privateRun), confirmed: true } as const;
  await assert.rejects(use(state, editor, command), /REVIEWER_REQUIRED/);
  await assert.rejects(use(state, { ...reviewer, id: admin.id }, command), /SEPARATE_APPROVER_REQUIRED/);
  await assert.rejects(use(state, { ...reviewer, grants: { checklist: "approve" } }, command), /NOT_FOUND/);
  await use(state, reviewer, command);
  const event = auditEvent(admin, "review", now, { private: "利用者氏名：架空花子" }, null);
  assert.deepEqual(auditMetadata(event).detail, {});
  assert.equal(maskContact("利用者氏名：架空花子、連絡先 a@b.jp 03-2222-5555"), "利用者氏名：[個人情報]、連絡先 [メールアドレス] [電話番号]");
});

test("download tickets bind tenant, caller, revision content and expire after 60 seconds", () => {
  const secret = "fixture-only-0123456789-0123456789";
  const timestamp = Date.parse(now);
  const target = { org: "org-a", actor: "actor-a", proposalId: "proposal-a", contentHash: sha("approved artifact") };
  const grant = issueDownload(secret, target, timestamp);
  assert.equal(verifyDownload(secret, grant.ticket, target.org, target.actor, timestamp + 59999).contentHash, target.contentHash);
  assert.throws(() => verifyDownload(secret, grant.ticket, target.org, target.actor, timestamp + 60000), /DOWNLOAD_TICKET_INVALID/);
  assert.throws(() => verifyDownload(secret, grant.ticket, "org-b", target.actor, timestamp), /DOWNLOAD_TICKET_INVALID/);
  assert.throws(() => verifyDownload(secret, grant.ticket, target.org, "actor-b", timestamp), /DOWNLOAD_TICKET_INVALID/);
  const [payload, mac] = grant.ticket.split(".");
  assert.throws(() => verifyDownload(secret, "X" + payload.slice(1) + "." + mac, target.org, target.actor, timestamp), /DOWNLOAD_TICKET_INVALID/);
});

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function docx(extra: Record<string, Uint8Array> = {}, protectedContent = "") {
  return Buffer.from(zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "word/document.xml": strToU8('<w:document xmlns:w="' + word + '" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:tbl><w:tr><w:tc><w:p>' +
      '<w:pPr><w:pStyle w:val="Normal"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>' +
      '<w:r><w:t>架空市点検要領第3条に従う。点検記録は</w:t></w:r><w:r><w:rPr><w:rFonts w:eastAsia="游明朝"/><w:b/></w:rPr><w:t>3</w:t></w:r>' +
      '<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>0日間</w:t></w:r><w:r><w:t>保存する。</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '<w:p><w:commentRangeStart w:id="1"/><w:hyperlink r:id="r1"><w:r><w:t>参照先</w:t></w:r></w:hyperlink>' +
      '<w:commentRangeEnd w:id="1"/><w:r><w:drawing/></w:r><w:ins w:id="2"><w:r><w:t>履歴</w:t></w:r></w:ins>' +
      protectedContent + '</w:p><w:sectPr/></w:body></w:document>'),
    "word/_rels/document.xml.rels": strToU8('<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://www.mhlw.go.jp/"/></Relationships>'),
    "word/media/image.png": Uint8Array.from([1, 2, 3, 4]),
    "word/header1.xml": strToU8("<header/>"), "word/footer1.xml": strToU8("<footer/>"),
    "word/comments.xml": strToU8("<comments/>"), "word/numbering.xml": strToU8("<numbering/>"),
    ...extra,
  }));
}

test("OOXML rewrites text across runs preserving style, media, relationship, revision and section parts", async () => {
  const bytes = docx();
  const meta = { document_id: "manual", document_version: "v1", title: "文書", format: "docx" as const,
    jurisdiction: "架空市", service: "通所介護" };
  const input = await parseDocument(meta, bytes);
  const replacement = input.segments[0].text.replace("30日間", "125日間");
  const revised = await rewriteBytes(input, input.segments[0], replacement);
  const v4 = await import("../src/lib/regulatory/span");
  const span = v4.makeSpan("synthetic-patch", input, input.segments[0], replacement, ["reference"], "原文と照合");
  assert.equal(span.original_span, "30");
  const bySpan = await rewriteBytes(input, input.segments[0], replacement,
    v4.checkSpan(span, input, input.segments[0], replacement, ["reference"]));
  assert.deepEqual(unzipSync(bySpan), unzipSync(revised));
  const oldParts = unzipSync(bytes);
  const currentParts = unzipSync(revised);
  const structure = strFromU8(currentParts["word/document.xml"]);
  assert.match(structure, /游明朝.*<w:b\/>.*<w:t>1<\/w:t>.*<w:u w:val="single"\/>.*<w:t>25日間<\/w:t>/);
  assert.match(structure, /commentRangeStart.*hyperlink.*drawing.*w:ins.*sectPr/);
  for (const [key, value] of Object.entries(oldParts)) if (key !== "word/document.xml") assert.deepEqual(currentParts[key], value);
  assert.notEqual(sha(bytes), sha(revised));
  assert.equal((await parseDocument(meta, revised)).segments[1].content_hash, input.segments[1].content_hash);
});

test("signed and protected packages and unsafe Word fields require review", async () => {
  for (const raw of [
    docx({ "_xmlsignatures/sig1.xml": strToU8("<signature/>") }),
    docx({ "word/settings.xml": strToU8('<w:settings xmlns:w="' + word + '"><w:documentProtection w:enforcement="1"/></w:settings>') }),
    docx({}, '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'),
  ]) {
    const state = await seedDemo(now);
    state.documents[0] = await parseDocument({ ...state.documents[0], format: "docx" }, raw);
    await makeProposal(state);
    assert.equal(state.proposals[0].verification?.status, "UNSUPPORTED_STRUCTURE");
    await assert.rejects(rewriteBytes(state.documents[0], state.documents[0].segments[0], "変更"), /COMPLEX_DOCX_PATCH/);
  }
});

test("grounding rejects forged amounts, changed units and unverifiable normalized citations even after approval", async () => {
  const state = await seedDemo(now);
  const proposal = await makeProposal(state);
  assert.equal((await inspectProposal(state, proposal, day, now)).status, "VERIFIED");
  for (const invalid of ["90日間", "60か月間", "60日間、追加料金100円で"]) {
    const altered = { ...proposal, patch: { ...proposal.patch, proposed_text: proposal.patch.proposed_text.replace("60日間", invalid) } };
    assert.equal(verifyProposal(state, altered, day, now).status, "CONTRADICTION");
  }
  await use(state, editor, { action: "review", decision: "edit", proposalId: proposal.patch.proposal_id,
    reason: "同じ数値でも単位が異なる", decisionHash: proposalHash(proposal),
    text: proposal.patch.proposed_text.replace("60日間", "60か月間") });
  await use(state, reviewer, { action: "review", decision: "approve", proposalId: proposal.patch.proposal_id,
    decisionHash: proposalHash(proposal), reason: "試験承認", confirmed: true });
  const docDigest = sha(canonical(state.documents));
  await assert.rejects(use(state, reviewer, { action: "apply", proposalId: proposal.patch.proposal_id }), /INDEPENDENT_VERIFICATION_BLOCKED/);
  assert.equal(sha(canonical(state.documents)), docDigest);

  const original = await seedDemo(now);
  const reg = original.regulations[1];
  reg.normalized_content[0].text = reg.normalized_content[0].text.replace("60", "80");
  const forged = await makeProposal(original);
  assert.equal((await verifyIndependent(original, forged, day, now)).status, "MISSING_EVIDENCE");
  forged.patch.source_citations[1].source_url = "https://example.invalid";
  assert.equal(verifyProposal(original, forged, day, now).status, "MISSING_EVIDENCE");
});

test("records validity and knowledge time separately with no inferred date when effective date is missing", async () => {
  const state = await seedDemo("2025-01-01T00:00:00Z");
  await execute(state, admin, { action: "temporal_record", versionId: "demo-new", window: {
    applicationFrom: "2025-05-01", applicationUntil: "2027-01-01", transitionFrom: "2025-04-01",
    transitionUntil: "2025-05-01", evidence: "当該附則",
  } }, now, day);
  assert.equal(regulationAt(state, state.regulations[1], "2025-05-05T00:00:00Z").temporal, undefined);
  const statuses = (day: string, knownAt = now) =>
    timeline(state, day, knownAt, false).entries.find(entry => entry.version_id === "demo-new")?.status;
  assert.equal(statuses("2025-03-31"), "PLANNED");
  assert.equal(statuses("2025-04-30"), "TRANSITION");
  assert.equal(statuses("2025-05-01"), "ACTIVE");
  assert.equal(statuses("2027-01-01"), "ENDED");
  assert.equal(statuses("2025-05-01", "2024-12-31T00:00:00Z"), undefined);
  state.regulations[1].effective_date = null;
  assert.equal(statuses("2025-05-01"), "UNKNOWN");
  const planned = structuredClone(state.regulations[1]);
  planned.effective_date = "2025-05-01";
  planned.version_id = "overlapping";
  state.regulations[1].effective_date = "2025-04-01";
  state.regulations.push(planned);
  assert.equal(statuses("2025-05-01"), "OVERLAP");
});

test("dry-run repeats without modifying originals or approval and rejects records from after the historical cutoff", async () => {
  const state = await seedDemo(now);
  const saved = canonical(state);
  const opts = [{ before: "demo-old", after: "demo-new" }];
  const computed = simulate(state, admin, opts, day, now, now, false);
  assert.deepEqual(computed.summary, { documents: 3, segments: 3, direct: 1, indirect: 1, review: 1, proposed: 1 });
  assert.equal(computed.estimate.measured, false);
  assert.equal(canonical(state), saved);
  assert.throws(() => simulate(state, admin, opts, day, "2026-01-01T00:00:00Z", now, true), /VERSION_NOT_OBSERVED_AS_OF/);
  const restricted = simulate(state, viewer, opts, day, now, now, false);
  assert.equal(restricted.summary.direct, 0);
  assert.equal(restricted.summary.indirect, 0);
});

test("dependency confirmation is persisted as evidence and cannot turn indirect impact into a patch", async () => {
  const state = await seedDemo(now);
  const edge = { action: "dependency", input: { from: { kind: "document", id: "training" },
    to: { kind: "clause", id: state.regulations[0].document_id, path: state.regulations[0].normalized_content[0].path },
    evidence: "関連手順の参照を管理担当者が確認" } } as const;
  await assert.rejects(use(state, reviewer, edge), /NOT_FOUND/);
  await use(state, admin, edge);
  await assert.rejects(use(state, admin, edge), /DEPENDENCY_EXISTS/);
  await use(state, admin, { action: "analyze", before: "demo-old", after: "demo-new" });
  const run = state.runs[0];
  const edgeImpact = run.impacts.find(item => item.documentId === "training" && item.kind === "INDIRECT_IMPACT")!;
  assert.ok(edgeImpact.evidence.includes("担当者による確認済み依存"));
  assert.ok(run.dependencies?.some(edge => edge.kind === "CONFIRMED"));
  await assert.rejects(use(state, admin, { action: "propose", runId: run.id, changeId: edgeImpact.changeId,
    segmentId: edgeImpact.segmentId }), /EVIDENCE_OR_SCOPE_REQUIRED/);
});

test("differential analysis matches full computation after edit and deletion and reranks when policy changes", async () => {
  const state = await seedDemo(now);
  const [before, after] = state.regulations;
  const cache = new DifferentialCache();
  const opts = { tenant: "case", cache };
  analyze(before, after, state.documents, day, "first", opts);
  const existing = state.documents[0];
  const revisedText = Buffer.from(existing.raw, "base64").toString()
    .replace("連絡先は所定の台帳を参照する。", "照会先は電話台帳に記録する。").replace("# 日常点検\n\n", "");
  const changed = await parseDocument({ ...existing, document_version: "new-version" }, Buffer.from(revisedText));
  const corpus = [changed, ...state.documents.slice(1)];
  const full = analyze(before, after, corpus, day, "next");
  const delta = analyze(before, after, corpus, day, "next", opts);
  assert.deepEqual(delta.impacts, full.impacts);
  assert.deepEqual(delta.dependencies, full.dependencies);
  assert.equal(delta.indexStats?.embedded, 1);
  assert.equal(delta.indexStats?.deleted, 1);
  assert.ok(delta.indexStats?.invalidatedDocuments.includes("checklist"));
  const repeat = analyze(before, after, corpus, day, "repeat", opts);
  assert.equal(repeat.indexStats?.reranked, false);
  assert.equal(repeat.indexStats?.embedded, 0);
  const future = analyze(before, after, corpus, "2024-04-01", "future", opts);
  assert.equal(future.indexStats?.reranked, true);
  const corrupt = structuredClone(corpus);
  corrupt[0].segments[0].text += "検証";
  assert.equal(analyze(before, after, corrupt, day, "corrupt", opts).indexStats?.mode, "fallback");
});

test("monitoring is idempotent, skips unchanged law bytes and backs off after provider failure", async () => {
  const state = await seedDemo(now);
  const lawId = "503AC0000000036";
  const revision = lawId + "_20240607_506AC0000000046";
  const { watchId } = registerWatch(state, { source: "egov", lawId, scope: { ...demoScope, jurisdiction: "全国" } }, now);
  const transport: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    if (String(url).includes("/law_revisions/")) return Response.json({ law_info: { law_id: lawId, law_num: "法令" }, revisions: [
      { law_revision_id: revision, law_title: "公開法令", amendment_enforcement_date: "2024-06-07",
        amendment_promulgate_date: "2024-06-07", current_revision_status: "CurrentEnforced" },
    ] });
    return Response.json({ law_info: { law_id: lawId, law_num: "法令", law_type: "Act", promulgation_date: "2021-05-19" },
      revision_info: { law_revision_id: revision, law_title: "公開法令", amendment_enforcement_date: "2024-06-07",
        amendment_promulgate_date: "2024-06-07" },
      law_full_text: { tag: "Law", children: [{ tag: "Paragraph", children: ["本文"] }] } });
  };
  const initial = await pollWatch(state, watchId, now, transport);
  assert.equal(initial.status, "CHANGED");
  await assert.rejects(pollWatch(state, watchId, now, transport), /WATCH_NOT_DUE/);
  const stable = await pollWatch(state, watchId, initial.nextCheckAt, async (url, init) => {
    assert.ok(String(url).includes("/law_revisions/"));
    return transport(url, init);
  });
  assert.equal(stable.status, "UNCHANGED");
  const failed = await pollWatch(state, watchId, stable.nextCheckAt, async () => new Response("", { status: 503 }));
  assert.equal(failed.error, "SOURCE_UNAVAILABLE");
  assert.equal(failed.attempts, 1);
  assert.equal(Date.parse(failed.nextCheckAt) - Date.parse(failed.checkedAt), 15 * 60_000);
  const failedAgain = await pollWatch(state, watchId, failed.nextCheckAt, async () => new Response("", { status: 503 }));
  assert.equal(failedAgain.attempts, 2);
  assert.equal(watchView(state, failedAgain.nextCheckAt)[0].lastSuccessAt, stable.checkedAt);
  assert.equal(state.regulations.length, 3);
});

test("local regulatory overlays remain subject to substantive review regardless of legal hierarchy", async () => {
  const rule: OverlayRule = { authority: "municipality", sourceRevision: "local-1", scope: demoScope,
    delegatedBy: { sourceRevision: "national-1", provision: "第2条" } };
  const fixture = new FixtureOverlayAdapter([rule]);
  const [copy] = await fixture.candidates();
  assert.equal(assessOverlay(copy, "架空市", "通所介護", day).status, "REVIEW_REQUIRED");
  assert.equal(assessOverlay(copy, "別の市", "通所介護", day).status, "OUT_OF_SCOPE");
});

test("background analyses persist a bounded retry plan, respect ownership, and detect stale inputs", async () => {
  const { queueAnalysis, runAnalysisJob } = await import("../src/lib/regulatory/jobs");
  const state = await seedDemo(now);
  const input = { before: "demo-old", after: "demo-new" };
  const job = queueAnalysis(state, editor, input, now, day);
  assert.throws(() => queueAnalysis(state, editor, input, now, day), /ANALYSIS_ALREADY_QUEUED/);
  await assert.rejects(runAnalysisJob(state, reviewer, job.jobId, now, async () => "run-123"), /NOT_FOUND/);
  let time = now;
  for (let i = 1; i <= 4; i++) {
    const attempt = await runAnalysisJob(state, editor, job.jobId, time, async () => { throw new Error("transient"); });
    assert.equal(attempt.attempt, i);
    assert.equal(attempt.status, i < 4 ? "RETRY" : "FAILED");
    if (attempt.retryAt) {
      await assert.rejects(runAnalysisJob(state, editor, job.jobId, time, async () => "run"), /ANALYSIS_JOB_NOT_DUE/);
      time = attempt.retryAt;
    }
  }
  const changed = await seedDemo(now);
  const queued = queueAnalysis(changed, editor, input, now, day);
  changed.documents[0].document_version = "later-version";
  assert.equal((await runAnalysisJob(changed, editor, queued.jobId, now, async () => "run")).status, "STALE");
  const ready = await seedDemo(now);
  const queuedReal = await use(ready, editor, { action: "analysis_queue", input });
  const status = await use(ready, editor, { action: "analysis_job_run", jobId: String(queuedReal.jobId) });
  assert.equal(status.status, "DONE");
  assert.equal(ready.runs[0].id, status.runId);
});
