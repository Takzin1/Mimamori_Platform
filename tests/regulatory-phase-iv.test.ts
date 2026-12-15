import assert from "node:assert/strict";
import test from "node:test";
import { seedWorkspaceDemo } from "../src/lib/regulatory/demo";
import { candidateDetail } from "../src/lib/regulatory/workspace-v4";
import { parseDocument } from "../src/lib/regulatory/documents";
import { canonical, sha } from "../src/lib/regulatory/model";
import { checkSpan, graphemeRange, overlaps } from "../src/lib/regulatory/span";
import { execute, proposalHash, type Actor } from "../src/lib/regulatory/workflow";
import { verifyProposal } from "../src/lib/regulatory/verification";

const now = "2026-12-15T00:00:00Z", date = now.slice(0,10);
const actor: Actor = { id: "synthetic-reviewer", role: "reviewer" };
async function initial() {
  const state = await seedWorkspaceDemo(now);
  const { runId } = await execute(state, actor, { action: "analyze", engine: "recovery", before: "demo-old", after: "demo-new" }, now, date);
  const run = state.runs.find(item => item.id === runId)!;
  return { state, run };
}
async function proposed() {
  const { state, run } = await initial();
  const row = run.recovery!.candidates.find(item => item.tier === 1)!;
  await execute(state, actor, { action: "propose", runId: run.id, changeId: row.changeId, segmentId: row.segmentId }, now, date);
  return { state, proposal: state.proposals[0] };
}

test("short and indirect references remain visible and never trigger an automatic patch", async () => {
  const { state, run } = await initial();
  const shortcut = run.recovery!.candidates.find(item => item.documentId === "shortcut" && item.tier === 2)!;
  assert.ok(shortcut.evidence.some(item => item.kind === "EXPLICIT_REFERENCE" && item.document.start !== null &&
    item.source.hash === state.regulations[0].content_hash));
  const dependent = run.recovery!.candidates.find(item => item.documentId === "checklist" &&
    item.evidence.some(value => value.kind === "INDIRECT_DEPENDENCY"))!;
  assert.equal(dependent.tier, 2);
  for (const candidate of [shortcut, dependent])
    await assert.rejects(execute(state, actor, { action: "propose", runId: run.id, changeId: candidate.changeId,
      segmentId: candidate.segmentId }, now, date), /EVIDENCE_OR_SCOPE_REQUIRED/);
  assert.throws(() => candidateDetail(state, { ...actor, role: "viewer", grants: { shortcut: "view" } }, run.id, shortcut.id), /NOT_FOUND/);
});

test("junctions keep combining characters intact and use UTF-16 coordinates", () => {
  assert.deepEqual(graphemeRange("🙏か\u3099保存する", "🙏き\u3099保存する"), { start: 2, end: 4, text: "き\u3099" });
  assert.deepEqual(graphemeRange("👩‍👧30日", "👩‍👧60日"), { start: 5, end: 6, text: "6" });
});

test("span requires independent grounding, unchanged original bytes and human approval", async () => {
  const { state, proposal } = await proposed();
  const span = proposal.span!;
  assert.equal(span.original_span, "3");
  assert.equal(span.replacement_span, "6");
  assert.equal(span.offset_encoding, "UTF16_SEGMENT");
  assert.equal(span.expected_document_hash, state.documents[0].content_hash);
  assert.equal(overlaps(span, { ...span, start_offset: span.end_offset }), true);
  assert.throws(() => checkSpan({ ...span, original_span_hash: sha("forged") },
    state.documents[0], state.documents[0].segments[1], proposal.patch.proposed_text, span.evidence_ids), /SPAN_RANGE_MISMATCH/);
  assert.equal(verifyProposal(state, { ...proposal, span: { ...span, evidence_ids: ["forged"] } }, date, now).status, "CONTRADICTION");
  await assert.rejects(execute(state, actor, { action: "apply", proposalId: proposal.patch.proposal_id }, now, date), /APPROVAL_REQUIRED/);
  await execute(state, actor, { action: "review", decision: "approve", proposalId: proposal.patch.proposal_id,
    confirmed: true, reason: "架空根拠を照合", decisionHash: proposalHash(proposal) }, now, date);
  const before = state.documents[0];
  const result = await execute(state, actor, { action: "apply", proposalId: proposal.patch.proposal_id }, now, date);
  const after = state.documents.find(item => item.document_version === result.afterVersion)!;
  assert.equal(Buffer.from(after.raw, "base64").toString(), Buffer.from(before.raw, "base64").toString().replace("30日", "60日"));
  assert.deepEqual(after.segments.filter(x => x.segment_id !== span.segment_id).map(x => x.content_hash),
    before.segments.filter(x => x.segment_id !== span.segment_id).map(x => x.content_hash));
  await assert.rejects(execute(state, actor, { action: "apply", proposalId: proposal.patch.proposal_id }, now, date), /APPROVAL_REQUIRED/);
});

test("newer document versions stop approved changes and preserve all existing bytes", async () => {
  const { state, proposal } = await proposed();
  await execute(state, actor, { action: "review", decision: "approve", proposalId: proposal.patch.proposal_id,
    confirmed: true, reason: "確認", decisionHash: proposalHash(proposal) }, now, date);
  state.documents.push(await parseDocument({ ...state.documents[0], document_version: "newer-v2" }, Buffer.from("他担当者の更新")));
  const digest = sha(canonical(state.documents));
  const result = await execute(state, actor, { action: "apply", proposalId: proposal.patch.proposal_id }, now, date);
  assert.equal(result.status, "CONFLICT");
  assert.equal(sha(canonical(state.documents)), digest);
});

test("warm index copies request state, excludes other scopes and expires", async () => {
  const { INDEX_MODEL, lexicalIndex } = await import("../src/lib/regulatory/analysis");
  const { WarmIndex, indexScope, restoreIndex } = await import("../src/lib/regulatory/persistent-index");
  const { state } = await initial();
  const scope = indexScope("tenant-1", "synthetic", { manual: "edit" });
  const cold = restoreIndex([], state.documents, scope, INDEX_MODEL);
  lexicalIndex(state.documents, cold.cache, scope);
  let clock = 10;
  const warm = new WarmIndex(() => clock, 1, 50);
  warm.publish(cold, 2);
  const isolated = warm.read(scope)!;
  isolated.cache.forScope(scope).vectors.clear();
  assert.ok(warm.read(scope)!.cache.forScope(scope).vectors.size > 0);
  assert.equal(warm.read(indexScope("tenant-2", "synthetic", { manual: "edit" })), undefined);
  assert.equal(warm.read(indexScope("tenant-1", "synthetic", {})), undefined);
  clock = 61;
  assert.equal(warm.read(scope), undefined);
});

test("review activity excludes background time and distinguishes estimates from invoices", async () => {
  const { activeInterval } = await import("../src/lib/regulatory/review-clock");
  const { operationCost } = await import("../src/lib/regulatory/cost");
  assert.equal(activeInterval(0, 100_000, 1000, true), 21000);
  assert.equal(activeInterval(0, 100_000, 1000, false), 0);
  assert.equal(activeInterval(25000, 100_000, 1000, true), 0);
  const usage = {model:"synthetic-model",llmCalls:1,inputTokens:1_000_000,outputTokens:100_000,
    dbReads:1,embeddings:1,reused:9,elapsedMs:9,storageBytes:null};
  assert.equal(operationCost(usage).providerEstimate, null);
  const result = operationCost(usage, {model:"synthetic-model",checkedOn:"2026-12-15",currency:"USD",
    source:"https://example.invalid/prices",inputPerMillion:3,outputPerMillion:15});
  assert.equal(result.providerEstimate?.amount,4.5);
  assert.equal(result.actualInvoice,null);
  assert.equal(result.cacheHitRate,.9);
});
