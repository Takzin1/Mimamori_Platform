import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const evaluate = (file) => JSON.parse(execFileSync(process.execPath, ["--import", "tsx", file],
  { cwd: root, encoding: "utf8", maxBuffer: 2_000_000 }));

const first = evaluate("evaluation/run.ts");
assert.equal(first.dataset.cases, 8);
assert.equal(first.methods.D.unchangedSegmentRetention, 1);

const second = evaluate("evaluation/phase-ii/run.ts");
assert.equal(second.differentialOneSegment.equivalent, true);
assert.equal(second.differentialOneSegment.samplesPerMethod, 30);
assert.equal(second.ooxml.structureRetention, 1);

const latest = evaluate("evaluation/phase-iii/run.ts");
assert.equal(latest.persistentOneSegment.equivalent, true);
assert.equal(latest.finalSynthetic.H.rewrite.appliedUnapproved, 0);
assert.equal(latest.finalSynthetic.H.rewrite.preservationRate, 1);
assert.equal(latest.finalPublic.H.rewrite, null);
assert.equal(latest.finalPublic.H.search.candidateRecall, 1);
assert.ok(latest.persistentOneSegment.restored.embeddings < latest.persistentOneSegment.full.embeddings);

const fourth = evaluate("evaluation/phase-iv/run.ts");
assert.ok(fourth.regression.A.document.f1 >= 0.842);
assert.ok(fourth.publicFinal.E.document.candidateRecall >= .95);
assert.equal(fourth.regression.E.document.fn, 0);
assert.equal(fourth.syntheticRewrite.appliedUnapproved, 0);
assert.equal(fourth.syntheticRewrite.retained, fourth.syntheticRewrite.unchanged);
assert.ok(fourth.index.every(sample => sample.equivalent));
console.log(JSON.stringify({ phaseI: first, phaseII: second, phaseIII: latest, phaseIV: fourth }, null, 2));
