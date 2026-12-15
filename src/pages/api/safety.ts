// src/pages/api/safety.ts
//   危機モード中の「無事です」ボタン
//   alerts(kind='safety') に記録 → 家族へ安心通知。
//   この記録が家族のロールコール（/api/crisis?rollcall=1）に反映される。
//   連打阻止：60秒以内の重複は弾く。
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";
import { getFamilyLineIds, pushLineMulti, tooFrequent } from "@/lib/mimamori-server";

const COOLDOWN_SEC = 60;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const { seniorUserId } = req.body as { seniorUserId?: string };
  if (!seniorUserId || seniorUserId.length > 128) {
    return res.status(400).json({ error: "seniorUserId is required" });
  }

  try {
    await verifyLineSubject(req, seniorUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    console.warn("Safety authentication failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return res.status(status).json({ error: "LINE authentication failed" });
  }

  try {
    if (await tooFrequent(seniorUserId, "safety", COOLDOWN_SEC)) {
      return res.status(200).json({ ok: true, deduped: true });
    }

    const { error } = await supabaseAdmin
      .from("mimamori_alerts")
      .insert({ senior_user_id: seniorUserId, kind: "safety" });
    if (error) {
      console.error("Safety insert error:", error);
      return res.status(500).json({ error: "Failed to record" });
    }

    const familyIds = await getFamilyLineIds(seniorUserId);
    if (familyIds.length > 0) {
      await pushLineMulti(familyIds, [
        {
          type: "text",
          text:
            "✅ 無事の確認がとれました\n" +
            "見守り中の方が「無事です」と知らせてくれました。ご安心ください。",
        },
      ]);
    }
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Safety API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
