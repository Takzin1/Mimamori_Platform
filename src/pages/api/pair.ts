import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { generateInviteCode } from "@/lib/utils";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";
import { isMissingRpc, rpcMessage } from "@/lib/supabase-rpc";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method === "POST") {
    return handleCreateLink(req, res);
  }
  if (req.method === "PUT") {
    return handleAcceptLink(req, res);
  }
  res.setHeader("Allow", "POST, PUT");
  return res.status(405).json({ error: "Method not allowed" });
}

/**
 * POST: 高齢者が招待コードを発行する
 */
async function handleCreateLink(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const { seniorUserId } = req.body as { seniorUserId?: string };
  if (!seniorUserId || seniorUserId.length > 128) {
    return res.status(400).json({ error: "seniorUserId is required" });
  }
  try {
    await verifyLineSubject(req, seniorUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const code = generateInviteCode();
  const expiresAt = new Date(Date.now() + 24 * 3600000).toISOString();
  try {
    const { error: rpcError } = await supabaseAdmin.rpc("issue_legacy_invite", {
      p_code: code,
      p_senior_user_id: seniorUserId,
      p_expires_at: expiresAt,
    });

    if (!rpcError) {
      return res.status(200).json({ code });
    }
    if (!isMissingRpc(rpcError, "issue_legacy_invite")) {
      console.error("Atomic invite issue failed", {
        code: (rpcError as { code?: string }).code ?? "unknown",
      });
      return res.status(500).json({ error: "Failed to create invite code" });
    }

    // Migration not applied yet: preserve the previous CAS-compatible path.
    await supabaseAdmin
      .from("invite_codes")
      .update({ is_used: true })
      .eq("senior_user_id", seniorUserId)
      .eq("is_used", false);

    const { error } = await supabaseAdmin.from("invite_codes").insert({
      code,
      senior_user_id: seniorUserId,
      expires_at: expiresAt,
      is_used: false,
    });
    if (error) throw error;
    return res.status(200).json({ code });
  } catch (err) {
    console.error("Create invite error:", {
      errorType: err instanceof Error ? err.name : "UnknownError",
    });
    return res.status(500).json({ error: "Failed to create invite code" });
  }
}

/**
 * PUT: 家族が招待コードを入力してペアリングする
 */
async function handleAcceptLink(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const { code, familyUserId } = req.body as { code?: string; familyUserId?: string };
  if (!code || !familyUserId || familyUserId.length > 128) {
    return res.status(400).json({ error: "code and familyUserId are required" });
  }
  try {
    await verifyLineSubject(req, familyUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  try {
    const { data: rpcRows, error: rpcError } = await supabaseAdmin.rpc(
      "accept_legacy_pairing",
      {
        p_code: code,
        p_family_user_id: familyUserId,
      }
    );

    if (!rpcError) {
      if (!Array.isArray(rpcRows) || rpcRows.length !== 1) {
        console.error("Atomic pairing returned an unexpected result shape");
        return res.status(500).json({ error: "ペアリングに失敗しました" });
      }
      return res.status(200).json({ message: "ペアリング完了！" });
    }

    if (!isMissingRpc(rpcError, "accept_legacy_pairing")) {
      const message = rpcMessage(rpcError);
      if (message.includes("self_pairing_forbidden")) {
        return res.status(400).json({ error: "自分自身とはペアリングできません" });
      }
      if (message.includes("invite_unavailable")) {
        return res.status(409).json({ error: "無効・期限切れ、または使用済みのコードです" });
      }
      console.error("Atomic pairing failed", {
        code: (rpcError as { code?: string }).code ?? "unknown",
      });
      return res.status(500).json({ error: "ペアリングに失敗しました" });
    }

    // Migration not applied yet: preserve the hardened compare-and-set fallback.
    const { data: invite } = await supabaseAdmin
      .from("invite_codes")
      .select("*")
      .eq("code", code.toUpperCase())
      .eq("is_used", false)
      .gte("expires_at", new Date().toISOString())
      .single();
    if (!invite) {
      return res.status(400).json({ error: "無効または期限切れのコードです" });
    }

    if (invite.senior_user_id === familyUserId) {
      return res.status(400).json({ error: "自分自身とはペアリングできません" });
    }

    const { data: consumed, error: consumeError } = await supabaseAdmin
      .from("invite_codes")
      .update({ is_used: true })
      .eq("code", code.toUpperCase())
      .eq("is_used", false)
      .gte("expires_at", new Date().toISOString())
      .select("code");
    if (consumeError) throw consumeError;
    if (!consumed || consumed.length === 0) {
      return res.status(409).json({ error: "このコードはすでに使用されています" });
    }

    const { error: linkError } = await supabaseAdmin
      .from("family_links")
      .upsert(
        [
          { senior_user_id: invite.senior_user_id, family_user_id: familyUserId },
          { senior_user_id: familyUserId, family_user_id: invite.senior_user_id },
        ],
        { onConflict: "senior_user_id,family_user_id" }
      );
    if (linkError) {
      await supabaseAdmin
        .from("invite_codes")
        .update({ is_used: false })
        .eq("code", code.toUpperCase())
        .eq("is_used", true);
      throw linkError;
    }

    await supabaseAdmin
      .from("users")
      .update({ role: "senior" })
      .eq("line_user_id", invite.senior_user_id);
    await supabaseAdmin
      .from("users")
      .update({ role: "family" })
      .eq("line_user_id", familyUserId);

    return res.status(200).json({ message: "ペアリング完了！" });
  } catch (err) {
    console.error("Accept invite error", {
      errorType: err instanceof Error ? err.name : "UnknownError",
    });
    return res.status(500).json({ error: "ペアリングに失敗しました" });
  }
}