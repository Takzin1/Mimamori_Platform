import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { isPlaceholderSecret, secretMatches } from "@/lib/server-secret";

/**
 * 未押下アラートチェック API
 *
 * Vercel の CRON で定期実行（vercel.json 参照）
 * family_links に「見守られる側」として登場する全ユーザーについて、
 * 最終チェックインから設定時間（6/12/24h）を超過していたら家族に通知する
 * （双方向ペアリング対応: role に依存しない）
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authHeader = req.headers.authorization;
  const cronSecret = process.env.CRON_SECRET;
  const notifySecret = process.env.NOTIFY_SECRET;
  if (
    !cronSecret ||
    isPlaceholderSecret(cronSecret) ||
    !notifySecret ||
    isPlaceholderSecret(notifySecret)
  ) {
    return res.status(503).json({ error: "Cron notification authentication not configured" });
  }
  if (!secretMatches(authHeader, `Bearer ${cronSecret}`)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) return res.status(503).json({ error: "App URL not configured" });

  try {
    // 見守られる側として family_links に登場する全ユーザーID（重複排除）
    const { data: links, error: linksError } = await supabaseAdmin
      .from("family_links")
      .select("senior_user_id");

    if (linksError) {
      console.error("family_links query error:", linksError);
      return res.status(500).json({ error: "Failed to fetch family links" });
    }

    const watchedIds = [...new Set((links || []).map((l) => l.senior_user_id))];

    if (watchedIds.length === 0) {
      return res.status(200).json({ message: "No watched users to check" });
    }

    // 対象ユーザーの情報を取得
    const { data: watchedUsers, error: usersError } = await supabaseAdmin
      .from("users")
      .select("line_user_id, display_name, alert_interval_hours")
      .in("line_user_id", watchedIds);

    if (usersError) {
      console.error("users query error:", usersError);
      return res.status(500).json({ error: "Failed to fetch users" });
    }

    let alertsSent = 0;
    let deliveryFailures = 0;

    for (const user of watchedUsers || []) {
      const intervalHours = user.alert_interval_hours || 12;

      // 最新のチェックインを取得
      const { data: lastCheckin, error: lastCheckinError } = await supabaseAdmin
        .from("checkins")
        .select("checked_in_at")
        .eq("line_user_id", user.line_user_id)
        .order("checked_in_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (lastCheckinError) throw lastCheckinError;

      // 一度も押していない人はスキップ（登録直後の誤報防止）
      if (!lastCheckin) continue;

      const elapsed =
        Date.now() - new Date(lastCheckin.checked_in_at).getTime();
      const thresholdMs = intervalHours * 3600000;
      if (elapsed <= thresholdMs) continue;

      // 直近23時間以内に既にアラート送信済みならスキップ（日次cronでの重複防止）
      const { data: recentAlert, error: recentAlertError } = await supabaseAdmin
        .from("alerts")
        .select("sent_at")
        .eq("senior_user_id", user.line_user_id)
        .gte("sent_at", new Date(Date.now() - 23 * 3600000).toISOString())
        .limit(1);
      if (recentAlertError) throw recentAlertError;

      if (recentAlert && recentAlert.length > 0) continue;

      let fullyDelivered = false;
      try {
        const response = await fetchWithTimeout(`${appUrl}/api/notify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-notify-secret": notifySecret,
          },
          body: JSON.stringify({
            seniorUserId: user.line_user_id,
            seniorName: user.display_name,
            type: "alert",
          }),
        });
        const delivery = (await response.json().catch(() => null)) as
          | { attempted?: number; sent?: number; failed?: number }
          | null;
        fullyDelivered =
          response.status === 200 &&
          typeof delivery?.attempted === "number" &&
          delivery.attempted > 0 &&
          delivery.sent === delivery.attempted &&
          delivery.failed === 0;

        if (!fullyDelivered) {
          deliveryFailures++;
          console.error("notify delivery incomplete", { status: response.status });
        }
      } catch (notifyError) {
        deliveryFailures++;
        console.error("notify delivery failed", {
          errorType: notifyError instanceof Error ? notifyError.name : "UnknownError",
        });
      }

      if (!fullyDelivered) continue;

      const { error: insertError } = await supabaseAdmin.from("alerts").insert({
        senior_user_id: user.line_user_id,
        sent_at: new Date().toISOString(),
        interval_hours: intervalHours,
      });
      if (insertError) throw insertError;
      alertsSent++;
    }

    return res.status(200).json({
      message: `Alert check complete. Sent ${alertsSent} alerts. Checked ${watchedUsers?.length || 0} users.`,
      alertsSent,
      deliveryFailures,
      checkedUsers: watchedUsers?.length || 0,
    });
  } catch (err) {
    console.error("Alert check error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
