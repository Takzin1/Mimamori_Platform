import type { NextApiRequest, NextApiResponse } from "next";
import {
  callAwsNormalizer,
  safeFallback,
} from "@/lib/aws-normalizer";
import type { SnowCategoryKey } from "@/lib/snow-triage";
import { isPlaceholderSecret, secretMatches } from "@/lib/server-secret";

const SAMPLE_TEXT = "ストーブつかねて、さーめて動けね";
const SAMPLE_ITEMS: SnowCategoryKey[] = ["heating_problem"];

type HealthResponse = {
  ok: boolean;
  mode: "bedrock" | "fallback";
  modelId: string | null;
  latencyMs: number;
  standardJapanese: string;
  shortSummary: string;
  errorCode?: string;
};

export function normalizerErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return "aws_normalizer_unavailable";
  if (error.name === "AbortError") return "timeout";
  if (error.message === "normalizer:not_configured") return "not_configured";
  if (/^normalizer:http_\d{3}$/.test(error.message)) {
    return error.message.replace("normalizer:", "");
  }
  return "aws_normalizer_unavailable";
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<HealthResponse | { error: string }>,
) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword || isPlaceholderSecret(adminPassword)) {
    return res.status(503).json({ error: "Admin authentication not configured" });
  }
  if (!secretMatches(req.body?.password, adminPassword)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const startedAt = Date.now();
  try {
    const normalized = await callAwsNormalizer({
      rawText: SAMPLE_TEXT,
      selectedItems: SAMPLE_ITEMS,
      area: "AWS新潟デモ",
    });
    return res.status(200).json({
      ok: true,
      mode: "bedrock",
      modelId: normalized.modelId,
      latencyMs: Date.now() - startedAt,
      standardJapanese: normalized.standardJapanese,
      shortSummary: normalized.shortSummary,
    });
  } catch (error) {
    const fallback = safeFallback(SAMPLE_TEXT, SAMPLE_ITEMS);
    return res.status(503).json({
      ok: false,
      mode: "fallback",
      modelId: null,
      latencyMs: Date.now() - startedAt,
      standardJapanese: fallback.standardJapanese,
      shortSummary: fallback.shortSummary,
      errorCode: normalizerErrorCode(error),
    });
  }
}
