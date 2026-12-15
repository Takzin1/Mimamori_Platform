// src/pages/api/unwell.ts
//   体調不良アラート：「体調がよくない」ボタン
//   alerts(kind='unwell') に記録 → 見守る家族へ LINE 緊急通知。
//   連打阻止：30秒以内の重複は記録せず ok を返す。
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";
import { getFamilyLineIds, pushLineMulti, tooFrequent } from "@/lib/mimamori-server";

const COOLDOWN_SEC = 30;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const { seniorUserId, note } = req.body as { seniorUserId?: string; note?: string };
  if (!seniorUserId || seniorUserId.length > 128) {
    return res.status(400).json({ error: "seniorUserId is required" });
  }

  try {
    await verifyLineSubject(req, seniorUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    console.warn("Unwell authentication failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return res.status(status).json({ error: "LINE authentication failed" });
  }

  try {
    // 連打阻止
    if (await tooFrequent(seniorUserId, "unwell", COOLDOWN_SEC)) {
      return res.status(200).json({ ok: true, deduped: true });
    }

    const { error } = await supabaseAdmin
      .from("mimamori_alerts")
      .insert({ senior_user_id: seniorUserId, kind: "unwell", note: note ?? null });
    if (error) {
      console.error("Unwell insert error:", error);
      return res.status(500).json({ error: "Failed to record" });
    }

    const familyIds = await getFamilyLineIds(seniorUserId);
    if (familyIds.length > 0) {
      await pushLineMulti(familyIds, [
        {
          type: "text",
          text:
            "⚠️ 体調がよくないお知らせ\n" +
            "見守り中の方が「体調がよくない」ボタンを押しました。\n" +
            "すぐに電話などで様子を確認してください。",
        },
      ]);
    }
    return res.status(200).json({ ok: true, notified: familyIds.length });
  } catch (err) {
    console.error("Unwell API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
