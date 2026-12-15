import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";
import { fetchWithTimeout } from "@/lib/fetch-timeout";

/**
 * チェックインAPI（元気ですボタン）
 * フロントからの直接DBアクセスを廃止し、
 * checkins への記録と家族への通知をサーバー側で一括処理する。
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { userId, displayName } = req.body as {
    userId?: string;
    displayName?: string;
  };

  if (!userId || userId.length > 128) {
    return res.status(400).json({ error: "userId is required" });
  }

  try {
    await verifyLineSubject(req, userId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    console.warn("Checkin authentication failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return res.status(status).json({ error: "LINE authentication failed" });
  }

  const checkedInAt = new Date().toISOString();

  try {
    // 1. チェックインを記録
    const { error: insertError } = await supabaseAdmin
      .from("checkins")
      .insert({
        line_user_id: userId,
        checked_in_at: checkedInAt,
      });
    if (insertError) {
      console.error("Checkin insert error:", insertError);
      return res.status(500).json({ error: "Failed to record checkin" });
    }

    // 2. 家族への通知（内部でnotifyを呼ぶ。失敗しても記録自体は成功扱い）
    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    let notified = false;
    try {
      if (appUrl) {
        const notifyRes = await fetchWithTimeout(`${appUrl}/api/notify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-notify-secret": process.env.NOTIFY_SECRET ?? "",
          },
          body: JSON.stringify({
            seniorUserId: userId,
            seniorName: displayName,
            type: "checkin",
          }),
        });
        const notifyBody = (await notifyRes.json().catch(() => null)) as
          | { sent?: number }
          | null;
        notified = typeof notifyBody?.sent === "number" && notifyBody.sent > 0;
        if (!notifyRes.ok) {
          console.error("notify failed", { status: notifyRes.status });
        }
      }
    } catch (notifyErr) {
      console.error("Notify call error:", notifyErr);
    }

    return res.status(200).json({
      checkedInAt,
      notified,
    });
  } catch (err) {
    console.error("Checkin API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
