import { unzipSync, zipSync, strToU8 } from "fflate";
import { performance } from "node:perf_hooks";
import publicData from "./public.json";
import holdout from "./holdout.json";
import { analyze, DifferentialCache, INDEX_MODEL, vectorBaseline } from "../../src/lib/regulatory/analysis";
import { parseDocument, DOCUMENT_PARSER, rewriteBytes } from "../../src/lib/regulatory/documents";
import { parseRegulatoryText } from "../../src/lib/regulatory/ingestion";
import { sha, type DocumentVersion, type Regulation, type Run, type Unit } from "../../src/lib/regulatory/model";
import { execute, proposalHash, type Actor } from "../../src/lib/regulatory/workflow";

const now = "2026-12-14T15:00:00.000Z";
const on = now.slice(0, 10);
const reviewer: Actor = { id: "fixture-reviewer", role: "reviewer" };
const methods = ["A", "B", "C", "D", "E"] as const;
type Method = typeof methods[number];
type Input = {
  id: string; before: Regulation; after: Regulation; documents: DocumentVersion[]; positives: string[]; expectedEdit?: string;
};
const newReport = () => ({
  elapsed: [] as number[], tp: 0, fp: 0, fn: 0, at5: 0, embedded: 0, queries: 0, editTrials: 0, edits: 0,
  wrong: 0, missed: 0, expectedEdits: 0, unchanged: 0, checked: 0, citations: 0, verifiedCitations: 0,
});
type Report = ReturnType<typeof newReport>;
const ratio = (a: number, b: number) => b ? a / b : null;

const law = (meta: Pick<Regulation, "document_id" | "version_id" | "title">, raw: string, effective: string | null,
  service: string, units = parseRegulatoryText(raw.split("\n"))): Regulation => ({
  ...meta, source: "synthetic", law_number: null, source_url: null, jurisdiction: "全国",
  document_type: "評価用", promulgation_date: null, publication_date: null, effective_date: effective,
  retrieved_at: now, content_hash: sha(raw), raw_content: raw, raw_encoding: "utf8", normalized_content: units,
  parser_version: "structural-upload/1", scope: { jurisdiction: "全国", services: [service], conditions: "" },
});

const document = (key: string, title: string, text: string, service: string, version = key + "-v1") =>
  parseDocument({ document_id: key, document_version: version, title, format: "txt", jurisdiction: "東京都", service }, Buffer.from(text));

async function syntheticInputs(): Promise<Input[]> {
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

async function publicInputs(): Promise<Input[]> {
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

function percentile(values: number[], point: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(point * sorted.length) - 1] ?? null;
}

function compare(report: Report, predicted: string[], truth: string[]) {
  const dedup = [...new Set(predicted)];
  report.tp += dedup.filter(id => truth.includes(id)).length;
  report.fp += dedup.filter(id => !truth.includes(id)).length;
  report.fn += truth.filter(id => !dedup.includes(id)).length;
  report.at5 += truth.filter(id => dedup.slice(0, 5).includes(id)).length;
  report.queries++;
}

async function benchmark(inputs: Input[], includeEdits: boolean) {
  const reports = Object.fromEntries(methods.map(method => [method, newReport()])) as Record<Method, Report>;
  for (const input of inputs) {
    const bySegment = new Map(input.documents.flatMap(doc => doc.segments.map(part => [part.segment_id, doc.document_id] as const)));
    for (const method of methods) {
      const report = reports[method];
      const cache = new DifferentialCache();
      let run: Run | undefined;
      let ranked: string[] = [];
      for (let i = 0; i < 12; i++) {
        const start = performance.now();
        if (method === "A" || method === "B") {
          ranked = vectorBaseline(input.before, input.after, input.documents, method === "A" ? "keyword" : "vector")
            .filter(item => item.score >= (method === "A" ? 1 : 0.18)).map(item => bySegment.get(item.segmentId)!);
          report.embedded += method === "B" ? input.documents.reduce((sum, doc) => sum + doc.segments.length, 0) : 0;
        } else {
          const asOf = method === "C" ? input.after.effective_date ?? on : on;
          const after = method === "C" ? { ...input.after, temporal: undefined, effective_date: asOf } : input.after;
          run = analyze(input.before, after, input.documents, asOf, "evaluation-" + input.id,
            { graph: method !== "C", ...(method === "E" ? { tenant: "benchmark", cache } : {}) });
          report.embedded += run.indexStats?.embedded ?? 0;
          ranked = run.impacts.filter(item => item.kind !== "NO_IMPACT").map(item => item.documentId);
        }
        report.elapsed.push(performance.now() - start);
      }
      compare(report, ranked, input.positives);
      if (!includeEdits || !run) continue;
      report.editTrials++;
      report.expectedEdits += Number(Boolean(input.expectedEdit));
      const direct = run.impacts.find(item => item.kind === "DIRECT_IMPACT" && item.documentId === "main");
      if (!direct) {
        report.missed += Number(Boolean(input.expectedEdit));
        continue;
      }
      const change = run.changes.find(item => item.id === direct.changeId);
      const doc = input.documents.find(doc => doc.document_id === direct.documentId)!;
      const part = doc.segments.find(item => item.segment_id === direct.segmentId)!;
      let output: string | undefined;
      if (method === "E") {
        const workspace = { documents: [...input.documents], regulations: [input.before, input.after], runs: [run], proposals: [] };
        await execute(workspace, reviewer, { action: "propose", runId: run.id, changeId: direct.changeId,
          segmentId: direct.segmentId }, now, on);
        const accepted = workspace.proposals[0] as import("../../src/lib/regulatory/model").Proposal;
        const proposalId = accepted.patch.proposal_id;
        report.citations += accepted.patch.source_citations.length;
        if (accepted.verification?.status === "VERIFIED" || accepted.verification?.status === "WARNING") {
          report.verifiedCitations += accepted.patch.source_citations.length;
          await execute(workspace, reviewer, { action: "review", proposalId, decision: "approve", reason: "合成試験",
            confirmed: true, decisionHash: proposalHash(accepted) }, now, on);
          const applied = await execute(workspace, reviewer, { action: "apply", proposalId }, now, on);
          const revised = workspace.documents.find(doc => doc.document_version === applied.afterVersion)!;
          output = revised.segments.find(item => item.segment_id === direct.segmentId)?.text;
          for (const previous of doc.segments.filter(item => item.segment_id !== direct.segmentId)) {
            report.checked++;
            if (revised.segments.find(item => item.segment_id === previous.segment_id)?.content_hash === previous.content_hash) report.unchanged++;
          }
        }
      } else if (change?.before && change.after && part.text.includes(change.before.text)) {
        // A text-only counterfactual for C/D, with no persistence or approval.
        output = part.text.replace(change.before.text, () => change.after!.text);
      }
      if (output) {
        report.edits++;
        report.wrong += Number(output !== input.expectedEdit);
      }
      report.missed += Number(Boolean(input.expectedEdit) && output !== input.expectedEdit);
    }
  }
  return Object.fromEntries(methods.map(method => {
    const report = reports[method];
    return [method, {
      search: { queries: report.queries, precision: ratio(report.tp, report.tp + report.fp), recall: ratio(report.tp, report.tp + report.fn),
        f1: ratio(2 * report.tp, 2 * report.tp + report.fp + report.fn), recallAt5: ratio(report.at5, report.tp + report.fn),
        tp: report.tp, fp: report.fp, fn: report.fn },
      rewrite: report.editTrials ? { proposals: report.edits, wrongEditRate: ratio(report.wrong, report.edits),
        missedEditRate: ratio(report.missed, report.expectedEdits), citationAccuracy: ratio(report.verifiedCitations, report.citations),
        retention: ratio(report.unchanged, report.checked), retainedSegments: report.unchanged } : null,
      compute: { searchSamples: report.elapsed.length, p50Ms: percentile(report.elapsed, .5),
        p95Ms: percentile(report.elapsed, .95), p99Ms: percentile(report.elapsed, .99), embeddings: report.embedded,
        modelTokens: 0, paidApiCost: 0 },
    }];
  }));
}

async function exerciseIncremental() {
  const [fixture] = await syntheticInputs();
  const text = Array.from({ length: 500 }, (_, index) => "点検項目" + index + "の確認は記録用紙を使用する。").join("\n");
  const original = await document("large", "点検項目", text, "通所介護");
  const changed = await document("large", "点検項目", text.replace("点検項目200", "見直し項目200"), "通所介護", "large-v2");
  const compare: Record<string, { time: number[]; embedded: number }> = {
    full: { time: [], embedded: 0 }, incremental: { time: [], embedded: 0 },
  };
  let equal = true;
  for (let i = 0; i < 30; i++) {
    const cache = new DifferentialCache();
    const first = [...fixture.documents, original];
    const second = [...fixture.documents, changed];
    analyze(fixture.before, fixture.after, first, on, "prime", { tenant: "benchmark", cache });
    const outputs = [];
    for (const mode of ["full", "incremental"]) {
      const start = performance.now();
      const result = analyze(fixture.before, fixture.after, second, on, "updated",
        mode === "incremental" ? { tenant: "benchmark", cache } : {});
      compare[mode].time.push(performance.now() - start);
      compare[mode].embedded += result.indexStats!.embedded;
      outputs.push(result.impacts);
    }
    equal = equal && JSON.stringify(outputs[0]) === JSON.stringify(outputs[1]);
  }
  return { equivalent: equal, samplesPerMethod: 30,
    metrics: Object.fromEntries(Object.entries(compare).map(([key, value]) => [key, {
      p50Ms: percentile(value.time, .5), p95Ms: percentile(value.time, .95), p99Ms: percentile(value.time, .99),
      totalEmbeddings: value.embedded, modelTokens: 0, paidApiCost: 0,
    }])) };
}

async function measureOoxml() {
  const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  let verifiedPackages = 0;
  let unchangedParts = 0;
  let checkedParts = 0;
  for (const [old, revised] of [["30", "125"], ["90", "6"], ["59", "60"], ["120", "210"]]) {
    const raw = Buffer.from(zipSync({
      "[Content_Types].xml": strToU8("<Types/>"),
      "word/document.xml": strToU8('<w:document xmlns:w="' + word + '"><w:body><w:tbl><w:tr><w:tc><w:p>' +
        '<w:r><w:rPr><w:rFonts w:eastAsia="游明朝"/><w:b/></w:rPr><w:t>' + old[0] + '</w:t></w:r>' +
        '<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>' + old.slice(1) + '日間</w:t></w:r>' +
        '</w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>変更しない段落</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'),
      "word/header1.xml": strToU8("<header/>"), "word/footer1.xml": strToU8("<footer/>"),
      "word/styles.xml": strToU8("<styles/>"), "word/media/sample.png": Uint8Array.from([4, 6, 7]),
    }));
    const meta = { document_id: "ooxml", document_version: "v1", title: "テスト", format: "docx" as const,
      service: "通所介護", jurisdiction: "全国" };
    const doc = await parseDocument(meta, raw);
    const output = await rewriteBytes(doc, doc.segments[0], revised + "日間");
    const after = await parseDocument(meta, output);
    if (after.segments[1].content_hash === doc.segments[1].content_hash) verifiedPackages++;
    const originalParts = unzipSync(raw);
    const outputParts = unzipSync(output);
    for (const [name, bytes] of Object.entries(originalParts)) if (name !== "word/document.xml") {
      checkedParts++;
      if (outputParts[name] && Buffer.from(outputParts[name]).equals(Buffer.from(bytes))) unchangedParts++;
    }
  }
  return { syntheticPackages: 4, structureVerified: verifiedPackages, checkedParts, unchangedParts,
    structureRetention: ratio(verifiedPackages, 4), untouchedPartRetention: ratio(unchangedParts, checkedParts) };
}

async function main() {
  const synthetic = await syntheticInputs();
  const publicCases = await publicInputs();
  console.log(JSON.stringify({
    metadata: { node: process.version, indexModel: INDEX_MODEL, parser: DOCUMENT_PARSER,
      development: "Phase I synthetic 8", finalSyntheticCases: synthetic.length,
      publicQueries: publicCases.length, publicLabeledPairs: publicCases.length * publicData.documents.length,
      asOf: on },
    finalSynthetic: await benchmark(synthetic, true), public: await benchmark(publicCases, false),
    differentialOneSegment: await exerciseIncremental(), ooxml: await measureOoxml(),
  }, null, 2));
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
