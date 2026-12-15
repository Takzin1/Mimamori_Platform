import type { NextApiRequest, NextApiResponse } from "next";
import { callAwsNormalizer, noAiText, safeFallback } from "@/lib/aws-normalizer";
import { getFamilyLineIds, pushLineMulti } from "@/lib/mimamori-server";
import { LineAuthError, verifyLineUser } from "@/lib/line-auth";
import {
  determineTriage,
  SNOW_CATEGORY_KEYS,
  SnowCategoryKey,
} from "@/lib/snow-triage";
import { supabaseAdmin } from "@/lib/supabase-admin";

const LABELS: Record<SnowCategoryKey, string> = {
  snow_blocked_entrance: "玄関が雪で埋まっている",
  need_snow_removal: "除雪が必要",
  lack_kerosene: "灯油不足",
  lack_food: "食料不足",
  lack_medicine: "薬不足",
  power_outage: "停電",
  water_outage: "断水",
  heating_problem: "暖房不可",
  cannot_go_hospital: "通院不可",
  cannot_contact_family: "家族と連絡不可",
};

type SnowReportBody = {
  seniorUserId?: unknown;
  items?: unknown;
  otherText?: unknown;
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const body = req.body as SnowReportBody;
  const seniorUserId =
    typeof body.seniorUserId === "string" ? body.seniorUserId.trim() : "";
  const items =
    body.items && typeof body.items === "object"
      ? (body.items as Record<string, unknown>)
      : {};
  const rawText =
    typeof body.otherText === "string" ? body.otherText.trim().slice(0, 300) : "";

  if (!seniorUserId || seniorUserId.length > 128) {
    return res.status(400).json({ error: "seniorUserId is required" });
  }

  try {
    const verifiedUserId = await verifyLineUser(req);
    if (verifiedUserId !== seniorUserId) {
      return res.status(403).json({ error: "User mismatch" });
    }
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    console.warn("Snow report authentication failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return res.status(status).json({ error: "LINE authentication failed" });
  }

  const selectedKeys = SNOW_CATEGORY_KEYS.filter((key) => items[key] === true);
  if (selectedKeys.length === 0 && !rawText) {
    return res.status(400).json({ error: "Select an item or enter a message" });
  }

  try {
    const since = new Date(Date.now() - 60000).toISOString();
    const { count, error: countError } = await supabaseAdmin
      .from("snow_reports")
      .select("id", { count: "exact", head: true })
      .eq("senior_user_id", seniorUserId)
      .gte("created_at", since);
    if (countError) throw countError;
    if ((count ?? 0) > 0) {
      return res.status(200).json({ ok: true, deduped: true });
    }

    const { data: user, error: userError } = await supabaseAdmin
      .from("users")
      .select("area, display_name")
      .eq("line_user_id", seniorUserId)
      .maybeSingle();
    if (userError) throw userError;

    let normalized = rawText ? safeFallback(rawText, selectedKeys) : noAiText();
    if (rawText) {
      try {
        normalized = await callAwsNormalizer({
          rawText,
          selectedItems: selectedKeys,
          area: user?.area ?? null,
        });
      } catch (error) {
        normalized = safeFallback(rawText, selectedKeys);
        console.warn("Snow normalizer fallback", {
          errorType: error instanceof Error ? error.name : "UnknownError",
          errorMessage:
            error instanceof Error ? error.message.slice(0, 300) : "unknown",
        });
      }
    }

    const triage = determineTriage(selectedKeys, normalized.signals);
    const row: Record<string, unknown> = {
      senior_user_id: seniorUserId,
      area: user?.area ?? null,
      other_text: rawText || null,
      normalized_text: normalized.standardJapanese || null,
      short_summary: normalized.shortSummary,
      ai_signals: normalized.signals,
      ai_confidence: normalized.confidence,
      ai_needs_confirmation: normalized.needsConfirmation,
      ai_confirmation_question: normalized.confirmationQuestion,
      ai_mode: normalized.mode,
      ai_model_id: normalized.modelId,
      triage_level: triage.level,
      triage_reasons: triage.reasons,
    };
    for (const key of selectedKeys) row[key] = true;

    const { error: insertError } = await supabaseAdmin
      .from("snow_reports")
      .insert(row);
    if (insertError) throw insertError;

    const familyIds = await getFamilyLineIds(seniorUserId);
    if (familyIds.length > 0) {
      const selectedSummary = selectedKeys.map((key) => LABELS[key]);
      const detailLines = [
        ...selectedSummary.map((label) => `・${label}`),
        ...(rawText ? [`・状況：${normalized.shortSummary}`] : []),
      ];
      const confirmationLine = normalized.needsConfirmation
        ? "\n内容の追加確認が必要です。"
        : "";
      await pushLineMulti(familyIds, [
        {
          type: "text",
          text:
            "❄️ 雪の困りごとが届きました\n" +
            `${user?.display_name ?? "見守り中の方"}さんより：\n` +
            detailLines.join("\n") +
            `${confirmationLine}\n様子の確認をお願いします。`,
        },
      ]);
    }

    return res.status(200).json({
      ok: true,
      reported: selectedKeys.length,
      aiMode: normalized.mode,
      needsConfirmation: normalized.needsConfirmation,
      triageLevel: triage.level,
    });
  } catch (error) {
    console.error("Snow report failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return res.status(500).json({ error: "Internal server error" });
  }
}
