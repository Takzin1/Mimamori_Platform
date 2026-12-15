import { randomBytes } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { createConfirmationSignature } from "@/lib/confirmation-link";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { isPlaceholderSecret, secretMatches } from "@/lib/server-secret";
import { sha256 } from "@/lib/v19-server";
import { isMissingRpc } from "@/lib/supabase-rpc";

type NotifyType = "checkin" | "alert";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // --- ③ 簡易認証（NOTIFY_SECRET を設定したときだけ有効） ---
  // 設定後は呼び出し側（LIFFアプリ・cron）も x-notify-secret ヘッダを付ける必要あり。

  const { seniorUserId, seniorName, type } = req.body as {
    seniorUserId?: string;
    seniorName?: string;
    type?: string;
  };

  if (!seniorUserId || seniorUserId.length > 128) {
    return res.status(400).json({ error: "seniorUserId is required" });
  }
  if (typeof seniorName === "string" && seniorName.length > 100) {
    return res.status(400).json({ error: "seniorName is too long" });
  }

  // --- ① type を明示的に検証。想定外は誤報を出さずに弾く ---
  if (type !== "checkin" && type !== "alert") {
    return res
      .status(400)
      .json({ error: "type must be 'checkin' or 'alert'" });
  }
  const notifyType = type as NotifyType;

  // 通知送信はサーバー内部専用。設定漏れ時も公開APIへフォールバックしない。
  const expectedSecret = process.env.NOTIFY_SECRET;
  if (!expectedSecret || isPlaceholderSecret(expectedSecret)) {
    return res.status(503).json({ error: "Notify authentication not configured" });
  }
  if (!secretMatches(req.headers["x-notify-secret"], expectedSecret)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL;
  if (!appUrl) return res.status(503).json({ error: "App URL not configured" });
  if (!token) {
    return res.status(500).json({ error: "LINE token not configured" });
  }

  try {
    // --- ② DBエラーを握り潰さない ---
    const { data: familyLinks, error: linksError } = await supabaseAdmin
      .from("family_links")
      .select("family_user_id")
      .eq("senior_user_id", seniorUserId);

    if (linksError) {
      console.error("family_links query error:", linksError);
      return res.status(500).json({ error: "Failed to fetch family links" });
    }

    if (!familyLinks || familyLinks.length === 0) {
      return res.status(200).json({
        message: "No family members linked",
        attempted: 0,
        sent: 0,
        failed: 0,
      });
    }

    const familyUserIds = familyLinks.map((l) => l.family_user_id);
    const { data: familyUsers, error: usersError } = await supabaseAdmin
      .from("users")
      .select("line_user_id")
      .in("line_user_id", familyUserIds);

    if (usersError) {
      console.error("users query error:", usersError);
      return res.status(500).json({ error: "Failed to fetch family users" });
    }

    if (!familyUsers || familyUsers.length === 0) {
      return res.status(200).json({
        message: "No family users found",
        attempted: 0,
        sent: 0,
        failed: 0,
      });
    }

    const timeText = new Date().toLocaleTimeString("ja-JP", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Tokyo",
    });

    // --- ⑤ 並列送信。1人失敗しても他は送る ---
    const sendResults = await Promise.allSettled(
      familyUsers.map(async (user) => {
        const flexMessage = await buildFlexMessage(
          notifyType,
          seniorName,
          seniorUserId,
          user.line_user_id,
          timeText,
          process.env.CONFIRMATION_LINK_SECRET ?? expectedSecret,
          appUrl
        );

        const lineRes = await fetchWithTimeout(
          "https://api.line.me/v2/bot/message/push",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              to: user.line_user_id,
              messages: [flexMessage],
            }),
          }
        );

        if (lineRes.status !== 200) {
          throw new Error(`LINE push failed (${lineRes.status})`);
        }
        return { status: lineRes.status };
      })
    );

    const sent = sendResults.filter((r) => r.status === "fulfilled").length;
    const attempted = familyUsers.length;
    const failed = attempted - sent;

    console.log("notify summary", { attempted, sent, failed });

    const status = failed === 0 ? 200 : sent > 0 ? 207 : 502;
    return res.status(status).json({
      message: `Sent to ${sent} of ${attempted} family members`,
      attempted,
      sent,
      failed,
    });
  } catch (err) {
    console.error("Notify error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

// --- Flex Message 組み立て（checkin / alert で分岐） ---
async function buildFlexMessage(
  type: NotifyType,
  seniorName: string | undefined,
  seniorUserId: string,
  familyUserId: string,
  timeText: string,
  confirmationSecret: string,
  appUrl: string
) {
  const name = seniorName || "ご家族";

  if (type === "checkin") {
    const confirmationNonce = randomBytes(32).toString("base64url");
    const { expiresAt, signature } = createConfirmationSignature(
      seniorUserId,
      familyUserId,
      confirmationSecret,
      Date.now(),
      24 * 60 * 60,
      confirmationNonce
    );
    const { error: tokenError } = await supabaseAdmin.rpc("issue_confirmation_token", {
      p_token_hash: sha256(confirmationNonce),
      p_senior_user_id: seniorUserId,
      p_family_user_id: familyUserId,
      p_expires_at: new Date(expiresAt * 1000).toISOString(),
    });
    if (tokenError && !isMissingRpc(tokenError, "issue_confirmation_token")) {
      throw tokenError;
    }

    const confirmUrl =
      `${appUrl}/api/confirm?senior=${encodeURIComponent(seniorUserId)}` +
      `&family=${encodeURIComponent(familyUserId)}` +
      `&exp=${expiresAt}&sig=${signature}` +
      `&token=${encodeURIComponent(confirmationNonce)}`;

    return {
      type: "flex",
      altText: `${name}さんが「元気です」を押しました`,
      contents: {
        type: "bubble",
        body: {
          type: "box",
          layout: "vertical",
          contents: [
            {
              type: "text",
              text: "✅ 元気です通知",
              weight: "bold",
              size: "lg",
              color: "#1a5c2e",
            },
            {
              type: "text",
              text: `${name}さんが「元気です」ボタンを押しました`,
              wrap: true,
              margin: "md",
              size: "md",
            },
            {
              type: "text",
              text: `時刻: ${timeText}`,
              margin: "md",
              size: "sm",
              color: "#888888",
            },
          ],
        },
        footer: {
          type: "box",
          layout: "vertical",
          contents: [
            {
              type: "button",
              style: "primary",
              color: "#1a5c2e",
              action: {
                type: "uri",
                label: "確認したよ",
                uri: confirmUrl,
              },
            },
          ],
        },
      },
    };
  }

  // type === "alert"
  return {
    type: "flex",
    altText: `${name}さんから「元気です」が長時間押されていません`,
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "text",
            text: "⚠️ 確認が必要です",
            weight: "bold",
            size: "lg",
            color: "#c0392b",
          },
          {
            type: "text",
            text: `${name}さんから「元気です」が長時間押されていません。確認をお願いします。`,
            wrap: true,
            margin: "md",
            size: "md",
          },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "button",
            style: "primary",
            color: "#c0392b",
            action: {
              type: "uri",
              label: "アプリで確認",
              uri: appUrl,
            },
          },
        ],
      },
    },
  };
}
