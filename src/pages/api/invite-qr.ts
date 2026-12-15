// src/pages/api/invite-qr.ts
//   機能3「QRコードによる家族招待」
//   既存の6桁コード方式(/api/pair)は温存し、QR用に高エントロピーのワンタイムトークンを追加する。
//   - トークンはDBに SHA-256 ハッシュのみ保存（URLに推測可能なIDを含めない）
//   - 有効期限: 既定24時間・最大168時間(7日)
//   - ワンタイム: 使用時に status 条件付きUPDATEでアトミックに消費（横取り防止）
//   - 取消可能・発行/承諾/取消は監査ログに記録
//   POST   : 発行 {inviterUserId, seniorUserId?, ttlHours?} → {url, qrDataUrl, expiresAt, inviteId}
//   GET    : ?token= 承諾前の確認画面用（消費しない）→ {inviterName, seniorName, expiresAt}
//   PUT    : 承諾 {token, userId} → family_links 作成（既存 /api/pair PUT と同じ双方向）
//   DELETE : 取消 {inviteId, userId}
import type { NextApiRequest, NextApiResponse } from "next";
import QRCode from "qrcode";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { audit, isFamilyOf, newInviteToken, sha256 } from "@/lib/v19-server";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";

const DEFAULT_TTL_H = 24;
const MAX_TTL_H = 168;
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === "POST") return await create(req, res);
    if (req.method === "GET") return await preview(req, res);
    if (req.method === "PUT") return await accept(req, res);
    if (req.method === "DELETE") return await revoke(req, res);
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("invite-qr API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

async function create(req: NextApiRequest, res: NextApiResponse) {
  const { inviterUserId, seniorUserId, ttlHours } = req.body as {
    inviterUserId?: string;
    seniorUserId?: string;
    ttlHours?: number;
  };
  if (!inviterUserId || inviterUserId.length > 128)
    return res.status(400).json({ error: "inviterUserId is required" });
  try {
    await verifyLineSubject(req, inviterUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const senior = seniorUserId || inviterUserId; // 既定: 発行者自身の見守りへの招待
  if (senior.length > 128)
    return res.status(400).json({ error: "seniorUserId is invalid" });
  if (senior !== inviterUserId && !(await isFamilyOf(senior, inviterUserId))) {
    return res.status(403).json({ error: "見守り関係が確認できません" });
  }
  const miniapp = process.env.NEXT_PUBLIC_MINIAPP_URL;
  if (!miniapp) return res.status(503).json({ error: "Mini app URL not configured" });
  const inviteUrl = new URL(miniapp);
  let ttl = Number(ttlHours ?? DEFAULT_TTL_H);
  if (!Number.isFinite(ttl)) ttl = DEFAULT_TTL_H;
  ttl = Math.min(Math.max(ttl, 1), MAX_TTL_H);

  const token = newInviteToken(); // 生トークンはレスポンスのみ。DBはハッシュ
  const expiresAt = new Date(Date.now() + ttl * 3600000).toISOString();
  const { data, error } = await supabaseAdmin
    .from("mimamori_invites")
    .insert({
      token_hash: sha256(token),
      inviter_user_id: inviterUserId,
      senior_user_id: senior,
      expires_at: expiresAt,
    })
    .select("id")
    .single();
  if (error) {
    console.error("invite insert error:", error);
    return res.status(500).json({ error: "Failed to create invite" });
  }
  await audit(inviterUserId, "invite.create", {
    entityType: "invite",
    entityId: String(data.id),
    detail: { senior_user_id: senior, ttl_hours: ttl },
  });

  // LIFFのディープリンク（?以降はミニアプリ起動後に liff.state 経由で復元される）
  inviteUrl.searchParams.set("mkinvite", token);
  const url = inviteUrl.toString();
  const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 260 });
  return res.status(200).json({ inviteId: data.id, url, qrDataUrl, expiresAt });
}

async function findByToken(token: string) {
  const { data } = await supabaseAdmin
    .from("mimamori_invites")
    .select("*")
    .eq("token_hash", sha256(token))
    .single();
  return data ?? null;
}

function inviteState(inv: any): { code: string; message: string } | null {
  if (inv.revoked_at) return { code: "INVITE_REVOKED", message: "この招待は取り消されています" };
  if (new Date(inv.expires_at).getTime() < Date.now())
    return { code: "INVITE_EXPIRED", message: "この招待は期限切れです。もう一度発行してもらってください" };
  return null;
}

async function preview(req: NextApiRequest, res: NextApiResponse) {
  const token = req.query.token;
  if (!token || typeof token !== "string")
    return res.status(400).json({ error: "token is required" });
  const inv = await findByToken(token);
  if (!inv) return res.status(404).json({ error: "招待が見つかりません" });
  const bad = inviteState(inv);
  if (bad) return res.status(410).json({ error: bad.message, code: bad.code });
  if (inv.used_at)
    return res.status(410).json({ error: "この招待はすでに使用されています", code: "INVITE_ALREADY_USED" });

  const names: Record<string, string | null> = {};
  for (const uid of [inv.inviter_user_id, inv.senior_user_id]) {
    const { data: u } = await supabaseAdmin
      .from("users")
      .select("display_name")
      .eq("line_user_id", uid)
      .single();
    names[uid] = u?.display_name ?? null;
  }
  return res.status(200).json({
    inviterName: names[inv.inviter_user_id] ?? "ご家族",
    seniorName: names[inv.senior_user_id] ?? "見守り対象の方",
    expiresAt: inv.expires_at,
  });
}

async function accept(req: NextApiRequest, res: NextApiResponse) {
  const { token, userId } = req.body as { token?: string; userId?: string };
  if (!token || token.length > 512 || !userId || userId.length > 128)
    return res.status(400).json({ error: "token and userId are required" });
  try {
    await verifyLineSubject(req, userId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const inv = await findByToken(token);
  if (!inv) return res.status(404).json({ error: "招待が見つかりません" });
  const bad = inviteState(inv);
  if (bad) return res.status(410).json({ error: bad.message, code: bad.code });
  if (inv.senior_user_id === userId)
    return res.status(400).json({ error: "自分自身とはペアリングできません" });
  if (inv.used_at) {
    if (inv.used_by === userId) return res.status(200).json({ ok: true, replayed: true }); // 同一人の再タップは冪等
    return res.status(410).json({ error: "この招待はすでに使用されています", code: "INVITE_ALREADY_USED" });
  }

  // ワンタイム消費（未使用の場合のみ更新 = 同時タップの横取り防止）
  const { data: consumed } = await supabaseAdmin
    .from("mimamori_invites")
    .update({ used_by: userId, used_at: new Date().toISOString() })
    .eq("id", inv.id)
    .is("used_at", null)
    .select("id");
  if (!consumed || consumed.length === 0) {
    return res.status(410).json({ error: "この招待はすでに使用されています", code: "INVITE_ALREADY_USED" });
  }

  // 家族リンク作成（既存 /api/pair PUT と同じ双方向登録・既存動作を踏襲）
  const { error: linkError } = await supabaseAdmin.from("family_links").upsert(
    [
      { senior_user_id: inv.senior_user_id, family_user_id: userId },
      { senior_user_id: userId, family_user_id: inv.senior_user_id },
    ],
    { onConflict: "senior_user_id,family_user_id" }
  );
  if (linkError) {
    console.error("invite link error:", linkError);
    // リンク作成に失敗した場合は、この利用者が消費した招待だけを未使用へ戻す。
    await supabaseAdmin
      .from("mimamori_invites")
      .update({ used_by: null, used_at: null })
      .eq("id", inv.id)
      .eq("used_by", userId);
    return res.status(500).json({ error: "ペアリングに失敗しました" });
  }
  await supabaseAdmin.from("users").update({ role: "family" }).eq("line_user_id", userId);
  await audit(userId, "invite.accept", {
    entityType: "invite",
    entityId: String(inv.id),
    detail: { senior_user_id: inv.senior_user_id },
  });
  return res.status(200).json({ ok: true });
}

async function revoke(req: NextApiRequest, res: NextApiResponse) {
  const { inviteId, userId } = req.body as { inviteId?: number; userId?: string };
  if (!inviteId || !userId || userId.length > 128)
    return res.status(400).json({ error: "inviteId and userId are required" });
  try {
    await verifyLineSubject(req, userId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const { data: inv } = await supabaseAdmin
    .from("mimamori_invites")
    .select("*")
    .eq("id", inviteId)
    .single();
  if (!inv) return res.status(404).json({ error: "招待が見つかりません" });
  if (inv.inviter_user_id !== userId && inv.senior_user_id !== userId) {
    return res.status(403).json({ error: "取り消せるのは発行者または本人のみです" });
  }
  if (!inv.revoked_at) {
    await supabaseAdmin
      .from("mimamori_invites")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", inviteId);
    await audit(userId, "invite.revoke", { entityType: "invite", entityId: String(inviteId) });
  }
  return res.status(200).json({ ok: true });
}
