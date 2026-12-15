import { performance } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import { analyze, compareVersions, vectorBaseline } from "../../src/lib/regulatory/analysis";
import { canonical, sha, type Run, type Unit, type Workspace } from "../../src/lib/regulatory/model";
import { exportIndex, restoreIndex } from "../../src/lib/regulatory/persistent-index";
import { retrieveImpact, INTEGRATED_RETRIEVAL, RETRIEVAL_POLICY, type RetrievalOptions } from "../../src/lib/regulatory/retrieval";
import { execute, proposalHash } from "../../src/lib/regulatory/workflow";
import { document, law, now, on, publicInputs, syntheticInputs, type Input } from "../phase-ii/fixtures";
import errors from "./baseline-errors.json";
import publicFinal from "./public-final.json";
import holdout from "./holdout.json";
import frozen from "./frozen-policy.json";
import { baselineCases } from "./failure-baseline";

type Method = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";
const profile: Record<Exclude<Method, "A" | "B">, RetrievalOptions> = {
  C: {}, D: { temporal: true }, E: { graph: true }, F: { obligations: true },
  G: { rerank: true }, H: INTEGRATED_RETRIEVAL,
};
const methods: Method[] = ["A", "B", "C", "D", "E", "F", "G", "H"];
const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;
const percent = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] ?? null;
const reviewer = { id: "synthetic-research", role: "reviewer" as const };

async function finalPublic(): Promise<Input[]> {
  const docs = await Promise.all(publicFinal.documents.map(item => document(item.id, item.title, item.excerpt, item.service)));
  return publicFinal.queries.map(query => {
    const [before, after] = query.regulations.map((base, index) => {
      const unit = (index ? query.after : query.before) as Unit | null;
      return { ...law(base, unit?.text ?? "", base.effective_date, query.service, unit ? [unit] : []),
        source: "egov" as const, law_number: base.law_number, source_url: base.source_url,
        parser_version: base.parser_version, content_hash: base.content_hash };
    });
    return { id: query.id, before, after, documents: docs, positives:
      Object.entries(query.labels).filter(([, item]) => item.label !== "NO_IMPACT").map(([key]) => key) };
  });
}

async function finalSynthetic(): Promise<Input[]> {
  return Promise.all(holdout.map(async entry => {
    const title = "架空の東浜事業所運営基準";
    const id = "holdout-" + entry.id;
    const before = law({ document_id: id, version_id: "v1", title }, "第19条　" + entry.old, "2023-07-01", "訪問介護");
    const after = law({ document_id: id, version_id: "v2", title },
      "第" + (entry.when === "renumber" ? "21" : "19") + "条　" + entry.after,
      entry.when === "future" ? "2027-04-01" : entry.when === "unknown" ? null : "2025-04-01", "訪問介護");
    if (entry.when === "transition") after.temporal = {
      applicationFrom: "2027-04-01", applicationUntil: null, transitionFrom: "2025-04-01", transitionUntil: "2027-04-01",
      evidence: "合成の附則",
    };
    const prefix = title + "第19条を参照する。";
    const docs = await Promise.all([
      document("confirmed", "職員向け業務規程", prefix + entry.old + "\nケア日誌を所定の棚に置く。",
        entry.when === "outside" ? "訪問看護" : "訪問介護"),
      document("neighbor", "別の確認事項", entry.negative, "訪問介護"),
      document("connected", "作業チェックリスト", entry.linked ? "作業の詳細は [[confirmed]] を参照する。" : "机を整頓する。", "訪問介護"),
    ]);
    return { id, before, after, documents: docs,
      positives: entry.status === "NO_IMPACT" ? [] : ["confirmed", ...(entry.linked ? ["connected"] : [])],
      expectedEdit: entry.status === "DIRECT_IMPACT" ? prefix + entry.after : undefined };
  }));
}

function methodResult(input: Input, method: Method) {
  if (method === "A" || method === "B") {
    const map = new Map(input.documents.flatMap(doc => doc.segments.map(segment => [segment.segment_id, doc.document_id])));
    const values = vectorBaseline(input.before, input.after, input.documents, method === "A" ? "keyword" : "vector");
    return { candidates: [...new Set(values.map(x => map.get(x.segmentId)!))],
      hits: [...new Set(values.filter(x => x.score >= (method === "A" ? 1 : .18)).map(x => map.get(x.segmentId)!))], run: null };
  }
  const run = retrieveImpact(input.before, input.after, input.documents, on, "eval-" + input.id, profile[method]);
  return { candidates: [...new Set(run.obligationEvidence!.candidates.map(x => x.documentId))],
    hits: [...new Set(run.impacts.map(x => x.documentId))], run };
}

async function testPatch(input: Input, run: Run) {
  const impact = run.impacts.find(item => item.kind === "DIRECT_IMPACT");
  if (!impact) return {};
  const workspace: Workspace = { regulations: [input.before, input.after], documents: [...input.documents], runs: [run], proposals: [] };
  let denied = 0;
  try {
    await execute(workspace, reviewer, { action: "propose", runId: run.id, changeId: impact.changeId, segmentId: impact.segmentId }, now, on);
    const proposal = workspace.proposals[0];
    const proposalId = proposal.patch.proposal_id;
    try {
      await execute(workspace, reviewer, { action: "apply", proposalId }, now, on);
    } catch {
      denied++;
    }
    if (denied !== 1) return { unexpectedUnapproved: 1 };
    await execute(workspace, reviewer, { action: "review", proposalId, decision: "approve", confirmed: true,
      decisionHash: proposalHash(proposal), reason: "合成試験" }, now, on);
    const applied = await execute(workspace, reviewer, { action: "apply", proposalId }, now, on);
    const revised = workspace.documents.find(doc => doc.document_version === applied.afterVersion)!;
    const old = input.documents.find(doc => doc.document_id === impact.documentId)!;
    return { output: revised.segments.find(part => part.segment_id === impact.segmentId)?.text,
      citationTotal: proposal.patch.source_citations.length,
      citationCorrect: proposal.patch.source_citations.filter(cite =>
        [input.before, input.after].some(reg => reg.version_id === cite.version_id && reg.content_hash === cite.content_hash &&
          reg.normalized_content.some(unit => unit.path === cite.path && unit.text === cite.quote))).length,
      checked: old.segments.length - 1, unchanged: old.segments.filter(part => part.segment_id !== impact.segmentId &&
        revised.segments.some(after => after.segment_id === part.segment_id && after.content_hash === part.content_hash)).length,
      denied,
    };
  } catch {
    return { denied, blocked: 1 };
  }
}

async function benchmark(inputs: Input[], edits: boolean) {
  const summary = [];
  for (const method of methods) {
    const samples: number[] = [];
    let tp = 0, fp = 0, fn = 0, tn = 0, candidateHits = 0, recallAt5 = 0, reviews = 0,
      citationCorrect = 0, citationTotal = 0, patched = 0, correct = 0, missed = 0, checked = 0,
      unchanged = 0, unapproved = 0, denied = 0, blocked = 0;
    let correctnessDefined = false;
    for (const input of inputs) {
      const result = methodResult(input, method);
      const expected = (documentId: string) => input.positives.includes(documentId);
      const found = (documentId: string) => result.hits.includes(documentId);
      for (let repeat = 0; repeat < 8; repeat++) {
        const clock = performance.now();
        methodResult(input, method);
        samples.push(performance.now() - clock);
      }
      for (const doc of input.documents) {
        if (expected(doc.document_id)) {
          if (found(doc.document_id)) tp++;
          else fn++;
          if (result.candidates.includes(doc.document_id)) candidateHits++;
          if (result.hits.slice(0, 5).includes(doc.document_id)) recallAt5++;
        } else if (found(doc.document_id)) fp++;
        else tn++;
      }
      reviews += result.run?.impacts.filter(x => x.kind === "HUMAN_REVIEW_REQUIRED" || x.kind === "POSSIBLE_IMPACT").length ?? 0;
      if (!edits || !result.run) continue;
      correctnessDefined = true;
      const evaluated = await testPatch(input, result.run);
      if (evaluated.output !== undefined) {
        patched++;
        if (evaluated.output === input.expectedEdit) correct++;
      }
      if (input.expectedEdit && input.expectedEdit !== evaluated.output) missed++;
      checked += evaluated.checked ?? 0; unchanged += evaluated.unchanged ?? 0;
      citationCorrect += evaluated.citationCorrect ?? 0; citationTotal += evaluated.citationTotal ?? 0;
      denied += evaluated.denied ?? 0; unapproved += evaluated.unexpectedUnapproved ?? 0; blocked += evaluated.blocked ?? 0;
    }
    summary.push([method, {
      search: { tp, fp, fn, tn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn), f1: ratio(2 * tp, 2 * tp + fp + fn),
        candidateRecall: ratio(candidateHits, tp + fn), recallAt5: ratio(recallAt5, tp + fn),
        falseNegativeRate: ratio(fn, tp + fn), falsePositiveRate: ratio(fp, fp + tn),
        reviewCandidates: method === "A" || method === "B" ? null : reviews },
      rewrite: correctnessDefined ? { patched, correct, missed, wrong: patched - correct, blocked, localAccuracy: ratio(correct, patched),
        citationAccuracy: ratio(citationCorrect, citationTotal), preservationRate: ratio(unchanged, checked),
        retained: unchanged, checked, deniedUnapproved: denied, appliedUnapproved: unapproved } : null,
      timing: { samples: samples.length, p50Ms: percent(samples, .5), p95Ms: percent(samples, .95), p99Ms: percent(samples, .99),
        externalTokens: 0, paidApiCost: 0 },
    }]);
  }
  return Object.fromEntries(summary);
}

async function indexBenchmark(sample: Input) {
  const desc = Array.from({ length: 500 }, (_, i) => "保管手順の点検項目" + i + "を点検台帳へ記入する。").join("\n");
  const original = await document("scale", "点検手順", desc, "訪問介護");
  const updated = await document("scale", "点検手順", desc.replace("点検項目211", "変更箇所211"), "訪問介護", "scale-v2");
  const initial = [...sample.documents, original];
  const corpus = [...sample.documents, updated];
  const full: number[] = [], persistent: number[] = [];
  let countFull = 0, countPersistent = 0, equivalent = true;
  const memory = restoreIndex([], initial, "bench");
  retrieveImpact(sample.before, sample.after, initial, on, "prime", { ...INTEGRATED_RETRIEVAL, ...memory });
  const snapshot = JSON.stringify(exportIndex(memory, initial));
  for (let i = 0; i < 30; i++) {
    let start = performance.now();
    const rebuilt = retrieveImpact(sample.before, sample.after, corpus, on, "updated");
    full.push(performance.now() - start);
    start = performance.now();
    const restarted = restoreIndex(JSON.parse(snapshot), corpus, "bench");
    const reloaded = retrieveImpact(sample.before, sample.after, corpus, on, "updated", { ...INTEGRATED_RETRIEVAL, ...restarted });
    persistent.push(performance.now() - start);
    countFull += rebuilt.indexStats?.embedded ?? 0;
    countPersistent += reloaded.indexStats?.embedded ?? 0;
    equivalent &&= canonical(rebuilt.impacts) === canonical(reloaded.impacts) &&
      canonical(rebuilt.obligationEvidence) === canonical(reloaded.obligationEvidence);
  }
  const summarise = (samples: number[], embeddings: number) => ({
    embeddings, p50Ms: percent(samples, .5), p95Ms: percent(samples, .95), p99Ms: percent(samples, .99),
  });
  return { equivalent, samples: 30, serializedBytes: Buffer.byteLength(snapshot),
    full: summarise(full, countFull), restored: summarise(persistent, countPersistent) };
}

async function main() {
  if (canonical(frozen.cutoffs) !== canonical(RETRIEVAL_POLICY) || canonical(frozen.integrated) !== canonical(INTEGRATED_RETRIEVAL))
    throw new Error("Thresholds differ from the registered policy");
  const [oldPublic, oldSynthetic, publicData, syntheticData] = await Promise.all([publicInputs(), syntheticInputs(), finalPublic(), finalSynthetic()]);
  const legacyRows = await baselineCases();
  const oldRuns = new Map([...oldPublic, ...oldSynthetic].map(item => [item.id, methodResult(item, "H")]));
  const annotated = new Map(errors.map(item => [item.queryId + "/" + item.documentId, item]));
  const comparison = legacyRows.flatMap(row => {
    const result = oldRuns.get(row.queryId)!;
    const after = result.hits.includes(row.documentId);
    if (row.predicted === row.expected && after === row.expected) return [];
    const previous = annotated.get(row.queryId + "/" + row.documentId);
    const trace = result.run?.obligationEvidence?.candidates.find(item => item.documentId === row.documentId);
    return [{ ...row, predictedV3: after, candidateV3: result.candidates.includes(row.documentId),
      routesV3: trace?.routes ?? [], anchorsV3: trace?.anchors ?? [],
      classification: previous?.classification ?? "その他", presumedCause: previous?.presumedCause ?? "フェーズIIIで追加確認が必要",
      nextStep: previous?.nextStep ?? "根拠とラベルをレビューする" }];
  });
  const newErrors = publicData.flatMap(input => {
    const result = methodResult(input, "H");
    const old = analyze(input.before, input.after, input.documents, on, "legacy-detail");
    return input.documents.flatMap(doc => {
      const expected = input.positives.includes(doc.document_id);
      const predicted = old.impacts.some(impact => impact.documentId === doc.document_id && impact.kind !== "NO_IMPACT");
      const predictedV3 = result.hits.includes(doc.document_id);
      if (expected === predicted && expected === predictedV3) return [];
      const manifest = publicFinal.documents.find(x => x.id === doc.document_id)!;
      const query = publicFinal.queries.find(x => x.id === input.id)!;
      const match = result.run?.obligationEvidence?.candidates.find(x => x.documentId === doc.document_id);
      return [{ dataset: "public-final", queryId: input.id, documentId: doc.document_id, title: doc.title,
        before: query.before?.text ?? null, after: query.after?.text ?? null, article: query.provision,
        documentPosition: manifest.locator, sourceUrl: input.after.source_url, documentUrl: manifest.url,
        documentText: manifest.excerpt.slice(0, 600), strongest: null, expected, predicted, predictedV3,
        candidateV3: result.candidates.includes(doc.document_id), routesV3: match?.routes ?? [], anchorsV3: match?.anchors ?? [],
        classification: expected ? "法令番号参照の不足" : "意味的類似性による誤検出",
        presumedCause: expected
          ? "採用された確認キューには含まれず、同一通知の短い参照や関連語句は探索候補に残った。"
          : "異なる用途の通知・様式が広い意味で類似した。暫定ラベルでは個別の変更根拠がなく対象外。",
        nextStep: "別の新規検証セット上で通知の前文・見出し・関連する項番号との結合を検証する。",
      }];
    });
  });
  if (process.argv.includes("--save-errors")) await writeFile("evaluation/phase-iii/error-comparison.json",
    JSON.stringify([...comparison, ...newErrors], null, 2) + "\n");
  const legacy = publicData.map(item => {
    const run = analyze(item.before, item.after, item.documents, on, "legacy-" + item.id);
    const hits = new Set(run.impacts.filter(x => x.kind !== "NO_IMPACT").map(x => x.documentId));
    return { tp: item.positives.filter(id => hits.has(id)).length, fp: [...hits].filter(id => !item.positives.includes(id)).length,
      fn: item.positives.filter(id => !hits.has(id)).length };
  }).reduce((sum, item) => ({ tp: sum.tp + item.tp, fp: sum.fp + item.fp, fn: sum.fn + item.fn }), { tp: 0, fp: 0, fn: 0 });
  console.log(JSON.stringify({
    environment: { node: process.version, policy: RETRIEVAL_POLICY.version, policyHash: sha(canonical(frozen)), asOf: on },
    scope: { finalPublicQueries: publicData.length, finalPublicPairs: publicData.reduce((n, x) => n + x.documents.length, 0),
      finalSyntheticQueries: syntheticData.length, finalPublicRewriteMeasured: false },
    validationPublic: await benchmark(oldPublic, false),
    validationSynthetic: await benchmark(oldSynthetic, true),
    finalPublic: await benchmark(publicData, false),
    finalSynthetic: await benchmark(syntheticData, true),
    finalPublicLegacy: { ...legacy, f1: ratio(2 * legacy.tp, 2 * legacy.tp + legacy.fp + legacy.fn) },
    persistentOneSegment: await indexBenchmark(syntheticData[0]),
    changes: compareVersions(publicData[0].before, publicData[0].after).length,
  }, null, 2));
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
