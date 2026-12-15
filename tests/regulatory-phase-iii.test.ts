import assert from "node:assert/strict";
import test from "node:test";
import { compareVersions, INDEX_MODEL } from "../src/lib/regulatory/analysis";
import { seedDemo } from "../src/lib/regulatory/demo";
import { parseDocument } from "../src/lib/regulatory/documents";
import { parseRegulatoryText } from "../src/lib/regulatory/ingestion";
import { sha, canonical } from "../src/lib/regulatory/model";
import { compileObligation, validateObligation } from "../src/lib/regulatory/obligations";
import { exportIndex, restoreIndex } from "../src/lib/regulatory/persistent-index";
import { reviewEvent } from "../src/lib/regulatory/telemetry";
import { cosineSimilarity, INTEGRATED_RETRIEVAL, retrieveImpact } from "../src/lib/regulatory/retrieval";
import { referenceAliases, regulatoryTerms, scopedTerms } from "../src/lib/regulatory/terminology";
import { semanticDiff } from "../src/lib/regulatory/semantic-diff";
import { crossDocumentConsistency } from "../src/lib/regulatory/consistency";
import { regulatoryTwin } from "../src/lib/regulatory/twin";
import { execute, proposalHash, type Actor } from "../src/lib/regulatory/workflow";

const now = "2026-12-14T11:00:00Z";
const on = "2026-12-14";
const reviewer: Actor = { id: "demo-reviewer", role: "reviewer" };
const asCommand = (before = "demo-old", after = "demo-new") => ({ action: "analyze", before, after, engine: "evidence" } as const);

test("obligation slots are verifiable against exact Japanese offsets, units and modality", async () => {
  const state = await seedDemo(now);
  const source = state.regulations[0];
  const raw = "第2条　事業者は、事故報告書を７日以内に提出しなければならない。ただし、休業日を除く。";
  const units = parseRegulatoryText([raw]);
  const reg = { ...source, normalized_content: units, raw_content: raw, content_hash: sha(raw) };
  const unit = units[0];
  const record = compileObligation(reg, unit);
  assert.equal(record.obligated_entity?.quote, "事業者");
  assert.equal(record.regulated_action?.quote, "提出");
  assert.equal(record.regulated_object?.quote, "事故報告書");
  assert.equal(record.obligation_type, "DUTY");
  assert.equal(record.deadline?.quote, "７日以内");
  assert.deepEqual(record.units, ["日"]);
  assert.equal(record.extraction_status, "HUMAN_REVIEW_REQUIRED");
  assert.ok(record.exceptions.some(item => item.quote.includes("休業日")));
  assert.equal(validateObligation(reg, unit, record), true);
  record.numeric_constraints[0].quantity = "10";
  assert.equal(validateObligation(reg, unit, record), false);
});

test("prohibition, effort, permission and unknown assertions remain distinct", async () => {
  const [reg] = (await seedDemo(now)).regulations;
  const phrases = [
    ["原本を廃棄してはならない。", "PROHIBITION"], ["申請書を保存するよう努める。", "EFFORT"],
    ["電磁的方法で提出することができる。", "PERMISSION"], ["紙でも保存することを推奨する。", "RECOMMENDATION"],
    ["特定の場合は適用しない。", "EXCEPTION"], ["資料を管理できる場合には、調査の対象となる。", "UNKNOWN"],
  ] as const;
  for (const [text, type] of phrases) assert.equal(compileObligation(reg, parseRegulatoryText(["第1条　" + text])[0]).obligation_type, type);
});

test("semantic changes retain both exact provisions and ignore renumbering without content change", async () => {
  const [old, next] = (await seedDemo(now)).regulations;
  const left = { ...old, normalized_content: parseRegulatoryText(["第1条　事業者は、報告書を7日以内に提出するよう努める。"]) };
  const right = { ...next, normalized_content: parseRegulatoryText(["第1条　管理者は、報告書を14日以内に提出しなければならない。"]) };
  const [change] = semanticDiff(left, right, compareVersions(left, right));
  assert.ok(change.kinds.includes("EFFORT_TO_DUTY"));
  assert.ok(change.kinds.includes("ENTITY"));
  assert.ok(change.kinds.includes("QUANTITY"));
  assert.ok(change.kinds.includes("DEADLINE"));
  assert.match(change.before!.exact_source_text, /7日/);
  const relocated = { ...right, normalized_content: parseRegulatoryText(["第9条　事業者は、報告書を7日以内に提出するよう努める。"]) };
  assert.equal(semanticDiff(left, relocated, compareVersions(left, relocated))[0].status, "NON_SUBSTANTIVE");
});

test("terminology is versioned, service scoped and cannot confuse an official law alias", () => {
  assert.equal(referenceAliases("411M50000100037")[0].label, "居宅基準");
  assert.equal(referenceAliases("411M50000100038").length, 0);
  assert.equal(scopedTerms("411M50000100037", "訪問介護").some(term => term.id === "short-life"), false);
  assert.ok(regulatoryTerms.every(term => term.source.startsWith("https://") && term.version && term.relation));
  assert.ok(cosineSimilarity([1, 2], [1, 2]) > .9999);
  assert.equal(cosineSimilarity([NaN, 2], [1, 2]), 0);
  assert.equal(cosineSimilarity([1], [1, 2]), 0);
});

test("candidate and final queues differ, and no indirect or unknown verdict can generate a patch", async () => {
  const state = await seedDemo(now);
  await execute(state, reviewer, asCommand(), now, on);
  const run = state.runs[0];
  const direct = run.impacts.find(x => x.kind === "DIRECT_IMPACT");
  const indirect = run.impacts.find(x => x.kind === "INDIRECT_IMPACT");
  assert.ok(direct && indirect);
  assert.ok(run.obligationEvidence?.candidates.some(x => x.outcome === "RETRIEVAL_ONLY"));
  await assert.rejects(execute(state, reviewer, { action: "propose", runId: run.id,
    changeId: indirect.changeId, segmentId: indirect.segmentId }, now, on), /EVIDENCE_OR_SCOPE_REQUIRED/);
  await execute(state, reviewer, { action: "propose", runId: run.id, changeId: direct.changeId, segmentId: direct.segmentId }, now, on);
  const proposalId = state.proposals[0].patch.proposal_id;
  await assert.rejects(execute(state, reviewer, { action: "apply", proposalId }, now, on), /APPROVAL_REQUIRED/);
  await execute(state, reviewer, { action: "review", proposalId, decision: "approve", decisionHash: proposalHash(state.proposals[0]),
    reason: "合成検証", confirmed: true }, now, on);
  await execute(state, reviewer, { action: "apply", proposalId }, now, on);
  assert.equal(state.documents.at(-1)?.segments[0].content_hash, state.documents[0].segments[0].content_hash);

  const unknown = await seedDemo(now);
  unknown.regulations[1].scope.services = [];
  await execute(unknown, reviewer, asCommand(), now, on);
  assert.ok(unknown.runs[0].impacts.every(item => item.kind === "HUMAN_REVIEW_REQUIRED"));
});

test("on a process restart persistent vectors equal a full calculation, and invalid, stale or wrong-model rows fall back", async () => {
  const state = await seedDemo(now);
  const [before, after] = state.regulations;
  const fresh = restoreIndex([], state.documents, "org-A");
  const original = retrieveImpact(before, after, state.documents, on, "base", { ...INTEGRATED_RETRIEVAL, ...fresh });
  const payload = exportIndex(fresh, state.documents);
  const restored = restoreIndex(JSON.parse(JSON.stringify(payload)), state.documents, "org-A");
  assert.equal(restored.state, "RESTORED");
  const next = retrieveImpact(before, after, state.documents, on, "base", { ...INTEGRATED_RETRIEVAL, ...restored });
  assert.deepEqual(next.impacts, original.impacts);
  assert.deepEqual(next.obligationEvidence, original.obligationEvidence);
  assert.equal(next.indexStats?.embedded, 0);
  assert.ok((original.indexStats?.embedded ?? 0) > 0);

  const revisedText = Buffer.from(state.documents[0].raw, "base64").toString().replace(/\n連絡先.*$/, "");
  const shortened = await parseDocument({ ...state.documents[0], document_version: "v2" }, Buffer.from(revisedText));
  const replaced = [shortened, ...state.documents.slice(1)];
  const loaded = restoreIndex(payload, replaced, "org-A");
  const incremental = retrieveImpact(before, after, replaced, on, "base", { ...INTEGRATED_RETRIEVAL, ...loaded });
  const rebuilt = retrieveImpact(before, after, replaced, on, "base");
  assert.deepEqual(incremental.impacts, rebuilt.impacts);
  assert.equal(exportIndex(loaded, replaced)[0].segments.length, shortened.segments.length);
  const broken = structuredClone(payload);
  broken[0].segments[0].terms.push(["誤", 200]);
  assert.equal(restoreIndex(broken, state.documents, "org-A").state, "INVALID");
  assert.equal(restoreIndex(payload, state.documents, "org-A", INDEX_MODEL + "-changed").state, "COLD");
  assert.equal(restoreIndex(payload, [], "org-B").state, "COLD");
});

test("the Twin does not change document bytes and only reports conflicts for shared contexts", async () => {
  const state = await seedDemo(now);
  const base = state.documents[0];
  const documents = await Promise.all([
    ["manual-a", "点検記録は30日間保存しなければならない。", "通所介護"],
    ["manual-b", "点検記録は90日間保存しなければならない。", "通所介護"],
    ["manual-c", "点検記録は10日間保存しなければならない。ただし、対象外を除く。", "通所介護"],
    ["manual-d", "点検記録は15日間保存しなければならない。", "訪問介護"],
  ].map(([id, text, service]) => parseDocument({ ...base, document_id: id, document_version: id + "-v1", service }, Buffer.from(text))));
  assert.deepEqual(crossDocumentConsistency(documents)[0].positions.map(x => x.documentId), ["manual-a", "manual-b"]);
  state.documents.push(...documents);
  const original = canonical(state);
  const twin = regulatoryTwin(state, reviewer, [{ before: "demo-old", after: "demo-new" }], on, now, now, false);
  assert.equal(twin.consistency[0].status, "HUMAN_REVIEW_REQUIRED");
  assert.ok(twin.comparisons[0].graph.edges.some(item => item.kind === "POTENTIALLY_CONTRADICTS"));
  assert.equal(canonical(state), original);
  const limited = regulatoryTwin(state, { ...reviewer, grants: { "manual-a": "view" } },
    [{ before: "demo-old", after: "demo-new" }], on, now, now, false);
  assert.equal(limited.consistency.length, 0);
});

test("telemetry permits only bounded numbers and enumerated events with explicit consent", () => {
  const input = { action: "review_event", event: "CITATION_OPEN", eventId: crypto.randomUUID(), sessionId: crypto.randomUUID(), consent: true };
  assert.ok(reviewEvent.safeParse(input).success);
  assert.ok(!reviewEvent.safeParse({ ...input, durationMs: 180001 }).success);
  assert.ok(!reviewEvent.safeParse({ ...input, consent: false }).success);
  assert.ok(!reviewEvent.safeParse({ ...input, text: "private record" }).success);
});
