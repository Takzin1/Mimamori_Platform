// src/pages/api/crisis.ts
//   危機モード（災害時）の中枢。
//   GET  /api/crisis                                  -> { state }
//   GET  /api/crisis?rollcall=1&familyUserId=<lineId> -> { state, rollcall }
//   POST /api/crisis  (要ヘッダ x-admin-token)
//        { action:'activate', label?, region? } -> 発動＋全シニアへ一斉安否確認push
//        { action:'deactivate' }                -> 平常時へ
//
//   発動主体は今は管理者トークン方式（君 or 町の担当者が叩く）。
//   将来 J-ALERT 連携や家族ワンタップ発動に差し替え可能。
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { getSeniorLineIds, pushLineMulti } from "@/lib/mimamori-server";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";
import { isPlaceholderSecret, secretMatches } from "@/lib/server-secret";

const ADMIN_TOKEN = process.env.CRISIS_ADMIN_TOKEN ?? "";

async function currentState() {
  const { data, error } = await supabaseAdmin
    .from("crisis_state")
    .select("*")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ?? { active: false };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try {
    // ---- 状態取得 / ロールコール ----
    if (req.method === "GET") {
      const state = await currentState();
      const { rollcall, familyUserId } = req.query;
      if (rollcall && familyUserId) {
        const claimedFamilyUserId = String(familyUserId);
        try {
          await verifyLineSubject(req, claimedFamilyUserId);
        } catch (error) {
          const status = error instanceof LineAuthError ? error.statusCode : 503;
          console.warn("Crisis rollcall authentication failed", {
            errorType: error instanceof Error ? error.name : "UnknownError",
          });
          return res.status(status).json({ error: "LINE authentication failed" });
        }
        const list = await getRollcall(claimedFamilyUserId, state);
        return res.status(200).json({ state, rollcall: list });
      }
      return res.status(200).json({ state });
    }

    // ---- 発動 / 解除 ----
    if (req.method === "POST") {
      if (!ADMIN_TOKEN || isPlaceholderSecret(ADMIN_TOKEN)) {
        return res.status(503).json({ error: "crisis_admin_not_configured" });
      }
      if (!secretMatches(req.headers["x-admin-token"], ADMIN_TOKEN)) {
        return res.status(401).json({ error: "unauthorized" });
      }
      const { action, label, region, activatedBy } = (req.body ?? {}) as {
        action?: string;
        label?: string;
        region?: string;
        activatedBy?: string;
      };

      if (
        (typeof label === "string" && label.length > 100) ||
        (typeof region === "string" && region.length > 100) ||
        (typeof activatedBy === "string" && activatedBy.length > 100)
      ) {
        return res.status(400).json({ error: "input_too_long" });
      }

      if (action === "activate") {
        const { error } = await supabaseAdmin.from("crisis_state").insert({
          active: true,
          label: label ?? "災害発生",
          region: region ?? null,
          activated_by: activatedBy ?? null,
          activated_at: new Date().toISOString(),
        });
        if (error) throw error;

        const ids = await getSeniorLineIds();
        const result = await pushLineMulti(ids, [
          {
            type: "text",
            text:
              "🚨 緊急のお知らせ\n" +
              `${label ?? "災害"}が発生しました。\n` +
              "ご無事なら、アプリを開いて大きな「無事です」ボタンを押してください。\n" +
              "家族があなたの無事を待っています。",
          },
        ]);
        return res.status(200).json({ ok: true, broadcast: result });
      }

      if (action === "deactivate") {
        const { error } = await supabaseAdmin
          .from("crisis_state")
          .insert({ active: false, deactivated_at: new Date().toISOString() });
        if (error) throw error;
        return res.status(200).json({ ok: true });
      }

      return res.status(400).json({ error: "bad_action" });
    }

    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("Crisis API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

// 家族向けロールコール：この家族が見守る全シニアの安否一覧。
// family_links の値・users のキーは line_user_id を直接保持。
async function getRollcall(familyUserId: string, state: any) {
  const { data: links, error } = await supabaseAdmin
    .from("family_links")
    .select("senior_user_id")
    .eq("family_user_id", familyUserId);
  if (error) throw error;

  const seniorIds = (links ?? []).map((l: any) => l.senior_user_id);
  if (seniorIds.length === 0) return [];

  // 危機発動時刻以降の「無事です」記録だけ数える
  const since = state?.activated_at ?? new Date(0).toISOString();
  const { data: safe } = await supabaseAdmin
    .from("mimamori_alerts")
    .select("senior_user_id, created_at")
    .eq("kind", "safety")
    .in("senior_user_id", seniorIds)
    .gte("created_at", since);

  const safeMap = new Map<string, string>(
    (safe ?? []).map((a: any) => [a.senior_user_id, a.created_at])
  );

  const { data: users } = await supabaseAdmin
    .from("users")
    .select("line_user_id, display_name")
    .in("line_user_id", seniorIds);

  return (users ?? []).map((u: any) => ({
    seniorUserId: u.line_user_id,
    name: u.display_name ?? u.line_user_id,
    safe: safeMap.has(u.line_user_id),
    confirmedAt: safeMap.get(u.line_user_id) ?? null,
  }));
}
