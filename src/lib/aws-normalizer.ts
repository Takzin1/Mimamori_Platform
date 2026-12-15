import crypto from "crypto";
import { AI_SIGNAL_KEYS, AiSignal, SnowCategoryKey } from "@/lib/snow-triage";

export type NormalizedSnowText = {
  standardJapanese: string;
  shortSummary: string;
  signals: AiSignal[];
  confidence: "high" | "medium" | "low";
  needsConfirmation: boolean;
  confirmationQuestion: string | null;
  mode: "bedrock" | "fallback" | "not_used";
  modelId: string | null;
};

type NormalizerPayload = {
  rawText: string;
  selectedItems: SnowCategoryKey[];
  area: string | null;
};

const SIGNAL_SET = new Set<string>(AI_SIGNAL_KEYS);
const CONFIDENCE_SET = new Set(["high", "medium", "low"]);

const LOCAL_DIALECT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/ストーブ(?:が)?(?:つかね(?:え|ぇ)?|つかん)(?:で|て)?/g, "ストーブがつかなくて"],
  [/さー?め(?:え|ぇ|て)?/g, "寒くて"],
  [/動け(?:ね(?:え|ぇ)?|ん)/g, "動けない"],
  [/雪(?:が)?よーけ/g, "雪がたくさん"],
  [/玄関(?:から)?出らんね(?:え|ぇ)?/g, "玄関から出られない"],
  [/よーけ/g, "たくさん"],
  [/だすけ/g, "だから"],
  [/降って\s*玄関/g, "降って、玄関"],
];

function withJapanesePeriod(value: string): string {
  const text = value.trim();
  return text && !/[。！？!?]$/.test(text) ? text + "。" : text;
}

function localSignals(
  rawText: string,
  standardJapanese: string,
  selectedItems: SnowCategoryKey[],
): AiSignal[] {
  const text = rawText + "\n" + standardJapanese;
  const signals = new Set<AiSignal>(selectedItems);

  if (/(ストーブ|暖房).*(つか|使え|故障|寒)/.test(text)) {
    signals.add("heating_problem");
  }
  if (/(動けない|動けね|動けん|起き上がれない)/.test(text)) {
    signals.add("unable_to_move");
  }
  if (/(息苦|呼吸.{0,8}苦)/.test(text)) {
    signals.add("breathing_difficulty");
  }
  if (/(転ん|転倒|けが|怪我)/.test(text)) {
    signals.add("fall_or_injury");
  }
  if (/(玄関).*(出られない|埋ま)/.test(text)) {
    signals.add("snow_blocked_entrance");
  }
  return [...signals].slice(0, 14);
}

function safeString(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, maxLength)
    : null;
}

function parseResponse(value: unknown): NormalizedSnowText {
  if (!value || typeof value !== "object") throw new Error("normalizer:bad_json");
  const input = value as Record<string, unknown>;
  const standardJapanese = safeString(input.standardJapanese, 600);
  const shortSummary = safeString(input.shortSummary, 200);
  const signals = Array.isArray(input.signals)
    ? [...new Set(input.signals.filter((signal): signal is AiSignal =>
        typeof signal === "string" && SIGNAL_SET.has(signal)
      ))].slice(0, 14)
    : [];
  const confidence =
    typeof input.confidence === "string" && CONFIDENCE_SET.has(input.confidence)
      ? (input.confidence as NormalizedSnowText["confidence"])
      : null;
  const needsConfirmation = input.needsConfirmation;
  const confirmationQuestion =
    input.confirmationQuestion === null
      ? null
      : safeString(input.confirmationQuestion, 200);
  const mode = input.mode === "bedrock" ? "bedrock" : null;
  const modelId = safeString(input.modelId, 200);

  if (!standardJapanese || !shortSummary || !confidence ||
      typeof needsConfirmation !== "boolean" || !mode || !modelId) {
    throw new Error("normalizer:invalid_shape");
  }

  return {
    standardJapanese,
    shortSummary,
    signals,
    confidence,
    needsConfirmation,
    confirmationQuestion,
    mode,
    modelId,
  };
}

export function safeFallback(
  rawText: string,
  selectedItems: SnowCategoryKey[] = [],
): NormalizedSnowText {
  const source = rawText.trim();
  const locallyNormalized = LOCAL_DIALECT_RULES.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    source,
  );
  const standardJapanese = withJapanesePeriod(locallyNormalized);
  const changed = locallyNormalized !== source;

  return {
    standardJapanese,
    shortSummary: changed
      ? standardJapanese.slice(0, 200)
      : "住民から自由記述あり。原文を確認してください。",
    signals: localSignals(source, standardJapanese, selectedItems),
    confidence: changed ? "medium" : "low",
    needsConfirmation: true,
    confirmationQuestion: "詳しい状況を担当者が確認してください",
    mode: "fallback",
    modelId: null,
  };
}

export function noAiText(): NormalizedSnowText {
  return {
    standardJapanese: "",
    shortSummary: "選択式の困りごと報告",
    signals: [],
    confidence: "high",
    needsConfirmation: false,
    confirmationQuestion: null,
    mode: "not_used",
    modelId: null,
  };
}

export async function callAwsNormalizer(
  payload: NormalizerPayload
): Promise<NormalizedSnowText> {
  const url = process.env.AWS_NORMALIZER_URL;
  const secret = process.env.AWS_NORMALIZER_HMAC_SECRET;
  if (!url || !secret) throw new Error("normalizer:not_configured");

  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  const controller = new AbortController();
  const configuredTimeout = Number(process.env.AWS_NORMALIZER_TIMEOUT_MS ?? 5000);
  const timeoutMs = Number.isFinite(configuredTimeout)
    ? Math.min(Math.max(configuredTimeout, 1000), 10000)
    : 5000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-mimamori-timestamp": timestamp,
        "x-mimamori-signature": signature,
      },
      body,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`normalizer:http_${response.status}`);
    return parseResponse(await response.json());
  } finally {
    clearTimeout(timer);
  }
}
