import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { isPlaceholderSecret, secretMatches } from "@/lib/server-secret";

/**
 * 管理ダッシュボード用データAPI
 * ADMIN_PASSWORD による認証つき。見守り状況の全体サマリーを返す。
 * 各メンバーの直近チェックイン履歴(10件)も返す。
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { password } = req.body as { password?: string };
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminPassword || isPlaceholderSecret(adminPassword)) {
    return res.status(503).json({ error: "Admin authentication not configured" });
  }
  if (!secretMatches(password, adminPassword)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    // 見守られる側のユーザーID（family_linksのsenior側、重複排除）
    const { data: links, error: linksError } = await supabaseAdmin
      .from("family_links")
      .select("senior_user_id");
    if (linksError) throw linksError;

    const watchedIds = [...new Set((links || []).map((l) => l.senior_user_id))];

    // 全ユーザー数
    const { count: totalUsers, error: totalUsersError } = await supabaseAdmin
      .from("users")
      .select("*", { count: "exact", head: true });
    if (totalUsersError) throw totalUsersError;

    // 見守り対象者の詳細
    const { data: watchedUsers, error: usersError } = await supabaseAdmin
      .from("users")
      .select("line_user_id, display_name, alert_interval_hours")
      .in("line_user_id", watchedIds.length > 0 ? watchedIds : ["__none__"]);
    if (usersError) throw usersError;

    // 今日のチェックイン数（JST基準で当日0時から）
    const jstNow = new Date(Date.now() + 9 * 3600000);
    const jstToday = new Date(
      Date.UTC(
        jstNow.getUTCFullYear(),
        jstNow.getUTCMonth(),
        jstNow.getUTCDate()
      ) - 9 * 3600000
    ).toISOString();
    const { count: todayCheckins, error: todayCheckinsError } = await supabaseAdmin
      .from("checkins")
      .select("*", { count: "exact", head: true })
      .gte("checked_in_at", jstToday);
    if (todayCheckinsError) throw todayCheckinsError;

    // 各見守り対象者の最終チェックインと状態
    const members: {
      name: string;
      lastCheckin: string | null;
      elapsedHours: number | null;
      intervalHours: number;
      status: "ok" | "caution" | "alert" | "none";
      recentCheckins: string[];
    }[] = [];

    for (const user of watchedUsers || []) {
      const { data: recentCheckins, error: recentCheckinsError } = await supabaseAdmin
        .from("checkins")
        .select("checked_in_at")
        .eq("line_user_id", user.line_user_id)
        .order("checked_in_at", { ascending: false })
        .limit(10);
      if (recentCheckinsError) throw recentCheckinsError;
      const lastCheckin =
        recentCheckins && recentCheckins.length > 0 ? recentCheckins[0] : null;

      const intervalHours = user.alert_interval_hours || 12;
      let status: "ok" | "caution" | "alert" | "none" = "none";
      let elapsedHours: number | null = null;

      if (lastCheckin) {
        elapsedHours =
          (Date.now() - new Date(lastCheckin.checked_in_at).getTime()) /
          3600000;
        if (elapsedHours > intervalHours) status = "alert";
        else if (elapsedHours > intervalHours / 2) status = "caution";
        else status = "ok";
      }

      members.push({
        name: user.display_name || "（名前未設定）",
        lastCheckin: lastCheckin?.checked_in_at || null,
        elapsedHours:
          elapsedHours !== null ? Math.round(elapsedHours * 10) / 10 : null,
        intervalHours,
        status,
        recentCheckins: (recentCheckins || []).map((c) => c.checked_in_at),
      });
    }

    // 状態の悪い順に並べる
    const order = { alert: 0, caution: 1, none: 2, ok: 3 };
    members.sort((a, b) => order[a.status] - order[b.status]);

    // 直近のアラート送信履歴（10件）
    const { data: recentAlerts, error: recentAlertsError } = await supabaseAdmin
      .from("alerts")
      .select("senior_user_id, sent_at, interval_hours")
      .order("sent_at", { ascending: false })
      .limit(10);
    if (recentAlertsError) throw recentAlertsError;

    return res.status(200).json({
      summary: {
        totalUsers: totalUsers || 0,
        watchedCount: watchedIds.length,
        todayCheckins: todayCheckins || 0,
        alertCount: members.filter((m) => m.status === "alert").length,
      },
      members,
      recentAlerts: recentAlerts || [],
    });
  } catch (err) {
    console.error("Admin data error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
