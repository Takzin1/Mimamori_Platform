import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { verifyConfirmationSignature } from "@/lib/confirmation-link";
import { isFamilyOf, sha256 } from "@/lib/v19-server";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  // LINEメッセージのボタン（uri action）から開かれるのでGET
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const input = req.method === "POST" ? (req.body ?? {}) : req.query;
  const { senior, family, exp, sig, token } = input as Record<string, unknown>;

  // パラメータ不足 → エラーページ
  if (
    !senior ||
    !family ||
    typeof senior !== "string" ||
    typeof family !== "string" ||
    typeof exp !== "string" ||
    typeof sig !== "string"
  ) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(400).send(
      renderPage({
        ok: false,
        title: "リンクが正しくありません",
        message: "お手数ですが、もう一度通知から開いてください。",
      })
    );
  }

  const secret = process.env.CONFIRMATION_LINK_SECRET ?? process.env.NOTIFY_SECRET;
  if (!secret) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(503).send(
      renderPage({
        ok: false,
        title: "現在確認できません",
        message: "時間をおいて、最新の通知からもう一度お試しください。",
      })
    );
  }
  const expiresAt = Number(exp);
  const confirmationToken = typeof token === "string" && token.length <= 128 ? token : undefined;
  if (!verifyConfirmationSignature(senior, family, expiresAt, sig, secret, Date.now(), confirmationToken)) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(403).send(
      renderPage({
        ok: false,
        title: "リンクの有効期限が切れています",
        message: "最新の通知から、もう一度開いてください。",
      })
    );
  }

  try {
    if (!(await isFamilyOf(senior, family))) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.status(403).send(
        renderPage({
          ok: false,
          title: "確認できませんでした",
          message: "現在の見守り関係を確認できません。",
        })
      );
    }

    const tokenHash = confirmationToken ? sha256(confirmationToken) : null;
    const tokenQuery = tokenHash
      ? supabaseAdmin
.from("mimamori_confirmation_tokens")
          .select("id")
          .eq("token_hash", tokenHash)
          .eq("senior_user_id", senior)
          .eq("family_user_id", family)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null });
    const { data: tokenRow, error: tokenLookupError } = await tokenQuery;

    const tokenTableMissing =
      tokenLookupError?.code === "42P01" ||
      tokenLookupError?.code === "PGRST205";
    if (tokenLookupError && !tokenTableMissing) throw tokenLookupError;

    if (tokenRow && req.method === "GET") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.status(200).send(
        renderPage({
          ok: true,
          title: "確認しますか？",
          message: "「確認した」を押すと、ご家族が通知を確認したことを記録します。",
          form: { senior, family, exp, sig, token: confirmationToken },
        })
      );
    }

    if (tokenRow && req.method === "POST") {
      const { data, error } = await supabaseAdmin.rpc("consume_confirmation_token", {
        p_token_hash: tokenHash!,
        p_senior_user_id: senior,
        p_family_user_id: family,
      });
      if (error) throw error;
      const result = (data ?? {}) as { ok?: boolean; reason?: string };
      if (!result.ok) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.status(409).send(
          renderPage({
            ok: false,
            title: "この確認リンクは使用できません",
            message: "すでに確認済みか、有効期限が切れています。最新の通知からお試しください。",
          })
        );
      }
    } else if (!tokenRow && req.method === "GET") {
      const { error } = await supabaseAdmin.from("confirmations").insert({
        senior_user_id: senior,
        family_user_id: family,
      });
      if (error) throw error;
    } else {
      return res.status(409).json({ error: "confirmation_token_required" });
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(
      renderPage({
        ok: true,
        title: "確認を記録しました",
        message:
          "ありがとうございます。安否確認が記録されました。<br>このページは閉じて大丈夫です。",
      })
    );
  } catch (err) {
    console.error("Confirm error:", err);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(500).send(
      renderPage({
        ok: false,
        title: "記録に失敗しました",
        message:
          "時間をおいて、もう一度お試しください。何度も失敗する場合はご連絡ください。",
      })
    );
  }
}

// 確認結果を表示するシンプルなHTMLページ
function renderPage({
  ok,
  title,
  message,
  form,
}: {
  ok: boolean;
  title: string;
  message: string;
  form?: { senior: string; family: string; exp: string; sig: string; token?: string };
}) {
  const accent = ok ? "#1a5c2e" : "#c0392b";
  const icon = ok ? "✅" : "⚠️";
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} | 見守りくん</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Hiragino Kaku Gothic ProN",
        "Noto Sans JP", sans-serif;
      background: #f5f5f3;
      color: #333;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      background: #fff;
      border-radius: 20px;
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.08);
      padding: 40px 28px;
      max-width: 360px;
      width: 100%;
      text-align: center;
    }
    .icon { font-size: 56px; line-height: 1; margin-bottom: 16px; }
    h1 { font-size: 22px; color: ${accent}; margin-bottom: 12px; }
    p { font-size: 16px; line-height: 1.7; color: #555; }
    .brand {
      margin-top: 28px;
      font-size: 13px;
      color: #aaa;
      letter-spacing: 0.05em;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${icon}</div>
    <h1>${title}</h1>
    <p>${message}</p>
    ${form ? `<form method="post" style="margin-top:20px">
      <input type="hidden" name="senior" value="${escapeHtml(form.senior)}" />
      <input type="hidden" name="family" value="${escapeHtml(form.family)}" />
      <input type="hidden" name="exp" value="${escapeHtml(form.exp)}" />
      <input type="hidden" name="sig" value="${escapeHtml(form.sig)}" />
      ${form.token ? `<input type="hidden" name="token" value="${escapeHtml(form.token)}" />` : ""}
      <button type="submit" style="border:0;border-radius:12px;padding:12px 20px;background:${accent};color:#fff;font-size:16px;font-weight:700">確認した</button>
    </form>` : ""}
    <div class="brand">見守りくん</div>
  </div>
</body>
</html>`;
}


function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
