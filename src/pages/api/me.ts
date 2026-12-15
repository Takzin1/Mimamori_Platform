import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";

/**
 * 初期ロードAPI
 * フロントからの直接DBアクセスを廃止し、初期データ取得を一本化する。
 * users の upsert / role取得 / family_links確認 / checkins履歴 をまとめて返す。
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { userId, displayName, pictureUrl } = req.body as {
    userId?: string;
    displayName?: string;
    pictureUrl?: string;
  };

  if (!userId || userId.length > 128) {
    return res.status(400).json({ error: "userId is required" });
  }

  try {
    await verifyLineSubject(req, userId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    console.warn("Me authentication failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return res.status(status).json({ error: "LINE authentication failed" });
  }

  try {
    // 1. ユーザー登録 or 更新（upsert）
    const { error: upsertError } = await supabaseAdmin.from("users").upsert(
      {
        line_user_id: userId,
        display_name: displayName || null,
        picture_url: pictureUrl || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "line_user_id" }
    );
    if (upsertError) {
      console.error("User upsert error:", upsertError);
      return res.status(500).json({ error: "Failed to upsert user" });
    }

    // 2. ユーザー情報（role, 通知間隔）
    const { data: userData, error: userError } = await supabaseAdmin
      .from("users")
      .select("role, alert_interval_hours")
      .eq("line_user_id", userId)
      .single();
    if (userError) {
      console.error("User fetch error:", userError);
      return res.status(500).json({ error: "Failed to fetch user" });
    }

    // 3. 家族リンクの有無（見守られる側・見守る側どちらでも）
    const { data: seniorLinks } = await supabaseAdmin
      .from("family_links")
      .select("id")
      .eq("senior_user_id", userId)
      .limit(1);
    const { data: familyLinks } = await supabaseAdmin
      .from("family_links")
      .select("id")
      .eq("family_user_id", userId)
      .limit(1);
    const hasFamilyLink = Boolean(
      (seniorLinks && seniorLinks.length > 0) ||
        (familyLinks && familyLinks.length > 0)
    );

    // 4. 自分のチェックイン履歴（最新50件）
    const { data: checkins, error: checkinsError } = await supabaseAdmin
      .from("checkins")
      .select("checked_in_at")
      .eq("line_user_id", userId)
      .order("checked_in_at", { ascending: false })
      .limit(50);
    if (checkinsError) {
      console.error("Checkins fetch error:", checkinsError);
      return res.status(500).json({ error: "Failed to fetch checkins" });
    }

    return res.status(200).json({
      role: userData?.role || "senior",
      alertIntervalHours: userData?.alert_interval_hours || 12,
      hasFamilyLink,
      checkins: (checkins || []).map((c) => c.checked_in_at),
    });
  } catch (err) {
    console.error("Me API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
