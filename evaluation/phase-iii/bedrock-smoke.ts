import { performance } from "node:perf_hooks";
import publicData from "../phase-ii/public.json";
import { assessPublicPatch, invokeBedrock } from "../../src/lib/regulatory/bedrock";
import { ingest, ingestionSchema, verifyStoredQuote } from "../../src/lib/regulatory/ingestion";
import { sha, type Patch } from "../../src/lib/regulatory/model";

const live = process.env.REGULATORY_BEDROCK_RUN === "approved-public-only";
const numberEnv = (value: string | undefined) => value ? Number(value) : NaN;
const budget = numberEnv(process.env.REGULATORY_BEDROCK_MAX_USD);
const inputPrice = numberEnv(process.env.REGULATORY_BEDROCK_INPUT_USD_PER_1000);
const outputPrice = numberEnv(process.env.REGULATORY_BEDROCK_OUTPUT_USD_PER_1000);
const model = live ? process.env.REGULATORY_BEDROCK_MODEL_ID ?? "" : "synthetic-model";
const limit = 4;
const worstInputTokens = 12000; // The fixed public excerpt and system prompt are checked before sending.
const worstOutputTokens = 1024; // Fixed by the shared production Converse configuration.

async function main() {
  if (live && (!model || ![budget, inputPrice, outputPrice].every(value => Number.isFinite(value) && value > 0) ||
      limit * (worstInputTokens * inputPrice + worstOutputTokens * outputPrice) / 1000 > budget))
    throw new Error("An authorized model, validated unit prices and a sufficient fixed budget are required");
  const item = publicData.queries.find(query => query.id === "life-qualification")!;
  const [before, after] = publicData.regulations;
  const [beforeText, afterText] = [item.before!.text, item.after.text];
  const path = item.after.path;
  const scope = { jurisdiction: "全国", services: [item.service], conditions: "" };
  if (live) {
    const sources = await Promise.all([before, after].map(meta => ingest(ingestionSchema.parse({
      adapter: "egov", revision: meta.version_id, scope,
    }), new Date().toISOString())));
    if (sources.some((reg, i) => reg.content_hash !== publicData.regulations[i].content_hash) ||
        !await verifyStoredQuote(sources[0], path, beforeText) || !await verifyStoredQuote(sources[1], path, afterText))
      throw new Error("Public sources differ from the registered fixture");
  }
  const patch: Patch = {
    proposal_id: "synthetic-trial", document_id: "placeholder", document_version: "placeholder-v1", segment_id: "public-excerpt",
    original_text: beforeText, proposed_text: afterText, expected_before_hash: sha(beforeText),
    change_reason: "公開引用のみの試験", risk_flags: ["REPLACEMENT"], applicability_conditions: scope, requires_human_review: true,
    source_citations: [before, after].map((meta, i) => ({ document_id: meta.document_id, version_id: meta.version_id,
      source_url: meta.source_url, quote: i ? afterText : beforeText, path, content_hash: meta.content_hash })),
  };
  let successes = 0, structured = 0, grounded = 0, input = 0, output = 0, timeouts = 0, usageReported = 0;
  const observed: number[] = [];
  for (let trial = 0; trial < limit; trial++) {
    const started = performance.now();
    try {
      await assessPublicPatch(patch, model, async (id, request) => {
        if (Buffer.byteLength(request.system + request.payload) > worstInputTokens) throw new Error("Budget envelope exceeded");
        try {
          const response = live ? await invokeBedrock(id, request) :
            trial === 3 ? await Promise.reject(Object.assign(new Error("simulated"), { name: "TimeoutError" })) : {
              inputTokens: 160, outputTokens: 25,
              text: trial === 1 ? "{invalid" : JSON.stringify({
                supported: true, original: beforeText, replacement: trial === 2 ? "架空の追加" : afterText, risk: "none",
              }),
            };
          successes++;
          if (response.inputTokens !== undefined && response.outputTokens !== undefined) {
            usageReported++;
            input += response.inputTokens; output += response.outputTokens;
          }
          try {
            const parsed = JSON.parse(response.text);
            if (Object.keys(parsed).length === 4 && typeof parsed.supported === "boolean" && typeof parsed.original === "string"
                && typeof parsed.replacement === "string" && ["none", "context", "obligation", "exception", "timing"].includes(parsed.risk))
              structured++;
          } catch { /* Count invalid structured output. */ }
          return response;
        } catch (error) {
          if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) timeouts++;
          throw error;
        }
      });
      grounded++;
    } catch { /* Per-trial evidence contains counters only. */ }
    observed.push(performance.now() - started);
  }
  const order = observed.sort((a, b) => a - b);
  const p = (fraction: number) => order[Math.ceil(fraction * order.length) - 1];
  console.log(JSON.stringify({ mode: live ? "AUTHORIZED_PUBLIC_ONLY" : "MOCK", model,
    attempts: limit, retries: 0, providerSuccessRate: successes / limit, structuredSuccessRate: structured / limit,
    groundedQuoteRate: grounded / limit, timeouts, observedTokenUsage: { input, output, responses: usageReported },
    estimatedUsd: live && usageReported ? (input * inputPrice + output * outputPrice) / 1000 : null,
    budgetUsd: live ? budget : null, p50Ms: p(.50), p95Ms: p(.95), p99Ms: p(.99),
  }, null, 2));
}
void main().catch(error => { console.error(error.message); process.exitCode = 1; });
