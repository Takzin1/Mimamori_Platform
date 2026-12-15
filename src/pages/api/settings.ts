import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";

/** 通知間隔（6/12/24h）の更新API */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { userId, alertIntervalHours } = req.body as {
    userId?: string;
    alertIntervalHours?: number;
  };

  if (!userId || userId.length > 128) {
    return res.status(400).json({ error: "userId is required" });
  }
  if (![6, 12, 24].includes(alertIntervalHours as number)) {
    return res
      .status(400)
      .json({ error: "alertIntervalHours must be 6, 12, or 24" });
  }

  try {
    await verifyLineSubject(req, userId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    console.warn("Settings authentication failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return res.status(status).json({ error: "LINE authentication failed" });
  }

  try {
    const { error } = await supabaseAdmin
      .from("users")
      .update({ alert_interval_hours: alertIntervalHours })
      .eq("line_user_id", userId);
    if (error) {
      console.error("Settings update error:", error);
      return res.status(500).json({ error: "Failed to update settings" });
    }
    return res.status(200).json({ alertIntervalHours });
  } catch (err) {
    console.error("Settings API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}
