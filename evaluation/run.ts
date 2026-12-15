import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import data from "./synthetic.json";
import { analyze, vectorBaseline } from "../src/lib/regulatory/analysis";
import { parseDocument } from "../src/lib/regulatory/documents";
import { parseRegulatoryText } from "../src/lib/regulatory/ingestion";
import { emptyWorkspace, sha, type Regulation } from "../src/lib/regulatory/model";
import { execute, proposalHash, type Actor } from "../src/lib/regulatory/workflow";

type Fixture = {
  id: string; origin: string; before: string; after: string; effective_date?: string;
  documents: { id: string; text: string; service?: string }[];
  expected: Record<string, string>; edits: Record<string, string>;
};
const now = "2026-12-14T12:00:00Z";
const asOf = now.slice(0, 10);
const reviewer: Actor = { id: "synthetic-evaluation", role: "reviewer" };
const jurisdiction = "架空市";
const service = "通所介護";
const observationsSchema = z.object({
  method: z.enum(["A", "B", "C", "D"]), fixtureId: z.string(),
  predicted: z.array(z.string()), ranked: z.array(z.string()),
  edits: z.record(z.string(), z.string()).nullable(), citationsCorrect: z.number().int().nonnegative().nullable(),
  citationsTotal: z.number().int().nonnegative().nullable(), unsupported: z.number().int().nonnegative().nullable(),
  reviewSeconds: z.number().nonnegative().nullable(), totalSeconds: z.number().nonnegative().nullable(),
  tokens: z.number().int().nonnegative().nullable(), apiCost: z.number().nonnegative().nullable(),
  inferenceMs: z.number().nonnegative().nullable(), manualEdits: z.number().int().nonnegative().nullable(),
}).strict();
type Observation = z.infer<typeof observationsSchema>;
const fields = {
  citationsCorrect: null, citationsTotal: null, unsupported: null, reviewSeconds: null, totalSeconds: null,
  tokens: null, apiCost: null, inferenceMs: null, manualEdits: null,
};

async function prepare(fixture: Fixture) {
  const state = emptyWorkspace();
  state.regulations = [fixture.before, fixture.after].map((text, index): Regulation => ({
    document_id: "eval-law", title: "架空市運営要領", law_number: null, source: "synthetic", source_url: null,
    jurisdiction, document_type: "架空の要領", promulgation_date: null, publication_date: null,
    retrieved_at: now, effective_date: index ? fixture.effective_date ?? "2025-01-01" : "2024-01-01",
    version_id: index ? "v2" : "v1", content_hash: sha(text), raw_content: text, raw_encoding: "utf8",
    normalized_content: parseRegulatoryText(text.split("\n")), parser_version: "structural-upload/1",
    scope: { jurisdiction, services: [service], conditions: "" },
  }));
  state.documents = await Promise.all(fixture.documents.map(doc => parseDocument({
    document_id: doc.id, document_version: doc.id + "-original", title: doc.id, format: "txt",
    jurisdiction, service: doc.service ?? service,
  }, Buffer.from(doc.text))));
  return state;
}

async function benchmark(fixture: Fixture, repetitions: number) {
  const state = await prepare(fixture);
  const [before, after] = state.regulations;
  const keyById = new Map(state.documents.flatMap(doc => doc.segments.map(segment =>
    [segment.segment_id, doc.document_id + ":" + segment.paragraph_index] as const)));
  const c = vectorBaseline(before, after, state.documents);
  const latency: number[] = [];
  let run = analyze(before, after, state.documents, asOf, fixture.id);
  for (let index = 0; index < repetitions; index++) {
    const start = performance.now();
    run = analyze(before, after, state.documents, asOf, fixture.id);
    latency.push(performance.now() - start);
  }
  state.runs.push(run);
  const direct = run.impacts.filter(item => item.kind === "DIRECT_IMPACT");
  const indirect = run.impacts.filter(item => item.kind === "INDIRECT_IMPACT");
  const uncertain = run.impacts.filter(item => item.kind === "POSSIBLE_IMPACT" || item.kind === "HUMAN_REVIEW_REQUIRED");
  const observed: Observation = { ...fields, method: "D", fixtureId: fixture.id,
    predicted: [...direct, ...indirect].map(item => keyById.get(item.segmentId)!),
    ranked: [...direct, ...indirect, ...uncertain].map(item => keyById.get(item.segmentId)!),
    edits: {}, citationsCorrect: 0, citationsTotal: 0, unsupported: 0, tokens: 0, apiCost: 0, manualEdits: 0,
  };
  for (const item of direct) {
    await execute(state, reviewer, { action: "propose", runId: run.id, changeId: item.changeId, segmentId: item.segmentId }, now, asOf);
    const proposal = state.proposals.at(-1)!;
    const proposalId = proposal.patch.proposal_id;
    await execute(state, reviewer, { action: "review", proposalId, decision: "approve", decisionHash: proposalHash(proposal),
      reason: "合成データの試験承認", confirmed: true }, now, asOf);
    const result = await execute(state, reviewer, { action: "apply", proposalId }, now, asOf);
    const final = state.documents.find(doc => doc.document_version === result.afterVersion);
    if (!final) throw new Error("Expected applied version");
    const previous = state.documents.find(doc => doc.document_version === item.version)!;
    for (const [index, segment] of final.segments.entries()) {
      if (segment.content_hash !== previous.segments[index].content_hash)
        observed.edits![keyById.get(segment.segment_id)!] = segment.text;
    }
    for (const citation of proposal.patch.source_citations) {
      observed.citationsTotal!++;
      const legal = state.regulations.find(item => item.version_id === citation.version_id)!;
      if (citation.content_hash === legal.content_hash && legal.normalized_content.some(unit =>
        unit.path === citation.path && unit.text === citation.quote)) observed.citationsCorrect!++;
    }
    const key = keyById.get(item.segmentId)!;
    if (observed.edits![key] !== fixture.edits[key]) observed.unsupported!++;
  }
  const baseline: Observation = { ...fields, method: "C", fixtureId: fixture.id,
    predicted: c.filter(item => item.score >= 0.18).map(item => keyById.get(item.segmentId)!),
    ranked: c.map(item => keyById.get(item.segmentId)!), edits: null, tokens: 0, apiCost: 0 };
  return { latency, baseline, observed };
}

const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;
const sumMeasured = (values: (number | null)[]) => values.every(item => item !== null) ?
  values.reduce<number>((total, next) => total + (next ?? 0), 0) : null;

function summarize(rows: Observation[], fixtures: Fixture[]) {
  if (!rows.length) return { cases: 0, status: "not_measured" };
  let tp = 0, fp = 0, fn = 0, retrieved = 0, correctEdits = 0, missed = 0, wrong = 0, unaffected = 0, totalEdits = 0;
  const editRows = rows.filter(row => row.edits !== null);
  for (const row of rows) {
    const fixture = fixtures.find(item => item.id === row.fixtureId);
    if (!fixture) throw new Error("Unknown fixture ID: " + row.fixtureId);
    const truth = Object.entries(fixture.expected).filter(([, label]) => ["DIRECT_IMPACT", "INDIRECT_IMPACT"].includes(label))
      .map(([key]) => key);
    const predicted = new Set(row.predicted);
    tp += truth.filter(key => predicted.has(key)).length;
    fp += [...predicted].filter(key => !truth.includes(key)).length;
    fn += truth.filter(key => !predicted.has(key)).length;
    retrieved += truth.filter(key => row.ranked.slice(0, 5).includes(key)).length;
    if (row.edits) {
      const all = fixture.documents.flatMap(doc => doc.text.split("\n").filter(line => line.trim()).map((_, index) => doc.id + ":" + index));
      const expected = Object.keys(fixture.edits);
      if (Object.keys(row.edits).some(key => !all.includes(key))) throw new Error("Unknown edited segment");
      correctEdits += expected.filter(key => fixture.edits[key] === row.edits![key]).length;
      missed += expected.filter(key => fixture.edits[key] !== row.edits![key]).length;
      unaffected += all.filter(key => !expected.includes(key)).length;
      wrong += Object.keys(row.edits).filter(key => !expected.includes(key)).length;
      totalEdits += Object.keys(row.edits).length;
    }
  }
  return {
    cases: rows.length, editCases: editRows.length, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn), recallAt5: ratio(retrieved, tp + fn),
    wrongEditRate: ratio(wrong, unaffected), missedEditRate: ratio(missed, missed + correctEdits),
    citationAccuracy: ratio(sumMeasured(rows.map(row => row.citationsCorrect)) ?? 0, sumMeasured(rows.map(row => row.citationsTotal)) ?? 0),
    unsupportedGenerationRate: sumMeasured(rows.map(row => row.unsupported)) === null
      ? null : ratio(sumMeasured(rows.map(row => row.unsupported))!, totalEdits),
    unchangedSegmentRetention: ratio(unaffected - wrong, unaffected),
    reviewSeconds: sumMeasured(rows.map(row => row.reviewSeconds)), totalSeconds: sumMeasured(rows.map(row => row.totalSeconds)),
    tokens: sumMeasured(rows.map(row => row.tokens)), apiCost: sumMeasured(rows.map(row => row.apiCost)),
    inferenceMs: sumMeasured(rows.map(row => row.inferenceMs)), manualEdits: sumMeasured(rows.map(row => row.manualEdits)),
  };
}

async function main() {
  const fixtures: Fixture[] = z.array(z.object({
    id: z.string(), origin: z.literal("synthetic"), before: z.string(), after: z.string(),
    effective_date: z.iso.date().optional(),
    documents: z.array(z.object({ id: z.string(), text: z.string(), service: z.string().optional() })),
    expected: z.record(z.string(), z.string()), edits: z.record(z.string(), z.string()),
  })).parse(data);
  const external = process.argv[2] ?
    z.array(observationsSchema).parse(JSON.parse(await readFile(process.argv[2], "utf8"))) : [];
  const measured = await Promise.all(fixtures.map(fixture => benchmark(fixture, 30)));
  const times = measured.flatMap(result => result.latency).sort((a, b) => a - b);
  const percentile = (p: number) => times[Math.ceil(p * times.length) - 1];
  const rows = [...external, ...measured.flatMap(result => [result.baseline, result.observed])];
  console.log(JSON.stringify({
    dataset: { origin: "synthetic", cases: fixtures.length, asOf },
    methods: Object.fromEntries(["A", "B", "C", "D"].map(method =>
      [method, summarize(rows.filter(item => item.method === method), fixtures)])),
    analysisLatencyMs: { measurements: times.length, p50: percentile(.5), p95: percentile(.95) },
    businessTimeTargetsMinutes: [60, 40, 30], businessBaselineMinutesToValidate: 120,
  }, null, 2));
}
void main().catch(error => { console.error(error.message); process.exitCode = 1; });
