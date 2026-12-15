import { pathToFileURL } from "node:url";
import { analyze, vectorBaseline } from "../../src/lib/regulatory/analysis";
import { on, publicInputs, syntheticInputs, type Input } from "../phase-ii/fixtures";
import publicData from "../phase-ii/public.json";

export interface BaselineCase {
  dataset: "public" | "synthetic";
  queryId: string;
  documentId: string;
  title: string;
  before: string | null;
  after: string | null;
  article: string | null;
  sourceUrl: string | null;
  documentText: string;
  documentPosition: string;
  documentUrl: string | null;
  expected: boolean;
  predicted: boolean;
  strongest: { kind: string; text: string; reasons: string[]; score: number; line: number } | null;
  bestVector: number;
}

function evaluate(input: Input, dataset: BaselineCase["dataset"]): BaselineCase[] {
  const run = analyze(input.before, input.after, input.documents, on, "baseline");
  const vector = new Map(vectorBaseline(input.before, input.after, input.documents).map(item => [item.segmentId, item.score]));
  const [old] = input.before.normalized_content;
  const [next] = input.after.normalized_content;
  return input.documents.map(doc => {
    const best = run.impacts.filter(item => item.documentId === doc.document_id)
      .sort((a, b) => Number(b.kind !== "NO_IMPACT") - Number(a.kind !== "NO_IMPACT") || b.scores.rrf - a.scores.rrf)[0];
    const matched = doc.segments.find(part => part.segment_id === best?.segmentId);
    const manifest = dataset === "public" ? publicData.documents.find(item => "mhlw-" + item.id === doc.document_id) : null;
    return {
      dataset, queryId: input.id, documentId: doc.document_id, title: doc.title,
      before: old?.text ?? null, after: next?.text ?? null, article: next?.path ?? old?.path ?? null,
      sourceUrl: input.after.source_url,
      documentText: Buffer.from(doc.raw, "base64").toString(), documentPosition: manifest?.locator ?? "合成文書の冒頭",
      documentUrl: manifest?.url ?? null, expected: input.positives.includes(doc.document_id),
      predicted: run.impacts.some(item => item.documentId === doc.document_id && item.kind !== "NO_IMPACT"),
      strongest: best && matched ? {
        kind: best.kind, text: matched.text, reasons: best.evidence, score: best.scores.vector, line: matched.paragraph_index + 1,
      } : null,
      bestVector: Math.max(0, ...doc.segments.map(segment => vector.get(segment.segment_id) ?? 0)),
    };
  });
}

export async function baselineCases() {
  return [...(await publicInputs()).flatMap(input => evaluate(input, "public")),
    ...(await syntheticInputs()).flatMap(input => evaluate(input, "synthetic"))];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void baselineCases().then(rows => console.log(JSON.stringify(rows.filter(row => row.expected !== row.predicted), null, 2)));
}
