// src/pages/api/welfare.ts
//   機能2「家族からの『だいじょうぶ？』」
//   POST : 家族が送信（10分クールダウン → 429 + retry_after_seconds。本人へLINE push）
//   PUT  : 本人が回答（ok / not_great / need_help。二重回答は409。回答時は checkins にも記録し
//          家族画面の「最終確認」を更新する。not_great/need_help は家族へ即push）
//   GET  : ?seniorUserId=&as=senior … 本人向け未回答一覧 / &as=family&familyUserId= … 送信状況
//   既存API（checkin/unwell/safety）は変更しない。
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { getFamilyLineIds, pushLine, pushLineMulti } from "@/lib/mimamori-server";
import { audit, isFamilyOf } from "@/lib/v19-server";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";

const COOLDOWN_MIN = 10;

const RESPONSE_LABEL: Record<string, string> = {
  ok: "だいじょうぶ",
  not_great: "すこし不調",
  need_help: "助けがほしい",
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === "POST") return await send(req, res);
    if (req.method === "PUT") return await respond(req, res);
    if (req.method === "GET") return await query(req, res);
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("Welfare API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

// ---- 家族が送信 ----
async function send(req: NextApiRequest, res: NextApiResponse) {
  const { seniorUserId, familyUserId } = req.body as {
    seniorUserId?: string;
    familyUserId?: string;
  };
  if (!seniorUserId || !familyUserId || seniorUserId.length > 128 || familyUserId.length > 128) {
    return res.status(400).json({ error: "seniorUserId and familyUserId are required" });
  }
  try {
    await verifyLineSubject(req, familyUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  // 家族関係の確認（見守っている相手にのみ送れる）
  if (!(await isFamilyOf(seniorUserId, familyUserId))) {
    return res.status(403).json({ error: "見守り関係が確認できません" });
  }
  // 連打防止: 同一家族→同一本人は10分に1回
  const since = new Date(Date.now() - COOLDOWN_MIN * 60000).toISOString();
  const { data: recent } = await supabaseAdmin
    .from("mimamori_welfare_checks")
    .select("sent_at")
    .eq("family_user_id", familyUserId)
    .eq("senior_user_id", seniorUserId)
    .gte("sent_at", since)
    .order("sent_at", { ascending: false })
    .limit(1);
  if (recent && recent.length > 0) {
    const retry = Math.max(
      1,
      Math.ceil(
        (new Date(recent[0].sent_at).getTime() + COOLDOWN_MIN * 60000 - Date.now()) / 1000
      )
    );
    return res
      .status(429)
      .json({ error: `送信済みです。約${Math.ceil(retry / 60)}分後にもう一度送れます`, retry_after_seconds: retry });
  }

  const { data: wc, error } = await supabaseAdmin
    .from("mimamori_welfare_checks")
    .insert({ senior_user_id: seniorUserId, family_user_id: familyUserId })
    .select("id, sent_at")
    .single();
  if (error) {
    console.error("welfare insert error:", error);
    return res.status(500).json({ error: "Failed to record" });
  }
  await audit(familyUserId, "welfare.send", {
    entityType: "welfare_check",
    entityId: String(wc.id),
    detail: { senior_user_id: seniorUserId },
  });

  // 本人へLINE通知（失敗しても送信自体は成立）
  try {
    await pushLine(seniorUserId, [
      {
        type: "text",
        text:
          "💬 ごかぞくから「だいじょうぶ？」が とどいています。\n" +
          "アプリを ひらいて、ボタンで おへんじしてください。" +
          (process.env.NEXT_PUBLIC_MINIAPP_URL ? `\n${process.env.NEXT_PUBLIC_MINIAPP_URL}` : ""),
      },
    ]);
  } catch (e) {
    console.error("welfare push error:", e);
  }
  return res.status(200).json({ ok: true, id: wc.id, sent_at: wc.sent_at });
}

// ---- 本人が回答 ----
async function respond(req: NextApiRequest, res: NextApiResponse) {
  const { id, seniorUserId, response } = req.body as {
    id?: number;
    seniorUserId?: string;
    response?: string;
  };
  if (!id || !seniorUserId || seniorUserId.length > 128 || !response || !(response in RESPONSE_LABEL)) {
    return res.status(400).json({ error: "id, seniorUserId, response(ok|not_great|need_help) are required" });
  }
  try {
    await verifyLineSubject(req, seniorUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const { data: wc } = await supabaseAdmin
    .from("mimamori_welfare_checks")
    .select("*")
    .eq("id", id)
    .eq("senior_user_id", seniorUserId)
    .single();
  if (!wc) return res.status(404).json({ error: "対象が見つかりません" });
  if (wc.status === "answered") {
    return res.status(409).json({ error: "すでにおへんじ済みです", response: wc.response });
  }

  const respondedAt = new Date().toISOString();
  const { data: updated, error } = await supabaseAdmin
    .from("mimamori_welfare_checks")
    .update({ status: "answered", response, responded_at: respondedAt })
    .eq("id", id)
    .eq("senior_user_id", seniorUserId)
    .eq("status", "pending")
    .select("id"); // 二重回答の競合防止
  if (error) {
    console.error("welfare respond error:", error);
    return res.status(500).json({ error: "Failed to record" });
  }
  if (!updated || updated.length === 0) {
    // 競合で負けたリクエストは監査・checkin・通知の副作用へ進ませない。
    return res.status(409).json({ error: "すでにおへんじ済みです" });
  }
  await audit(seniorUserId, "welfare.respond", {
    entityType: "welfare_check",
    entityId: String(id),
    detail: { response },
  });

  // 回答を安否記録としても保存（家族画面の「最終確認」を更新するため既存 checkins に追記）
  await supabaseAdmin
    .from("checkins")
    .insert({ line_user_id: seniorUserId, checked_in_at: respondedAt });

  // 家族へ回答を通知（不調・要支援は強調）
  const familyIds = await getFamilyLineIds(seniorUserId);
  if (familyIds.length > 0) {
    const label = RESPONSE_LABEL[response];
    const text =
      response === "ok"
        ? `💚 「だいじょうぶ？」への おへんじ: ${label}`
        : `⚠️ 「だいじょうぶ？」への おへんじ: ${label}\nお電話などで様子を確認してください。`;
    await pushLineMulti(familyIds, [{ type: "text", text }]);
  }
  return res.status(200).json({ ok: true, response, responded_at: respondedAt });
}

// ---- 照会 ----
async function query(req: NextApiRequest, res: NextApiResponse) {
  const { seniorUserId, as, familyUserId } = req.query as Record<string, string>;

  if (as === "senior") {
    if (!seniorUserId || seniorUserId.length > 128)
      return res.status(400).json({ error: "seniorUserId is required" });
    try {
      await verifyLineSubject(req, seniorUserId);
    } catch (error) {
      const status = error instanceof LineAuthError ? error.statusCode : 503;
      return res.status(status).json({ error: "LINE authentication failed" });
    }
    // 本人: 未回答の受信一覧（新しい順・家族の表示名つき）
    const { data } = await supabaseAdmin
      .from("mimamori_welfare_checks")
      .select("id, family_user_id, message, sent_at")
      .eq("senior_user_id", seniorUserId)
      .eq("status", "pending")
      .order("sent_at", { ascending: false })
      .limit(5);
    const pending = data ?? [];
    let senderName: string | null = null;
    if (pending.length > 0) {
      const { data: u } = await supabaseAdmin
        .from("users")
        .select("display_name")
        .eq("line_user_id", pending[0].family_user_id)
        .single();
      senderName = u?.display_name ?? null;
    }
    return res.status(200).json({ pending, senderName });
  }

  // 家族: 直近の送信と回答状況。
  // seniorUserId 省略時は family_links から見守り相手を自動解決する
  // （既存の /api/me は相手のIDを返さないため、クライアント変更を最小にする）。
  if (!familyUserId || familyUserId.length > 128)
    return res.status(400).json({ error: "familyUserId is required" });
  try {
    await verifyLineSubject(req, familyUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  let senior = seniorUserId ?? null;
  if (senior) {
    if (!(await isFamilyOf(senior, familyUserId))) {
      return res.status(403).json({ error: "見守り関係が確認できません" });
    }
  } else {
    const { data: links } = await supabaseAdmin
      .from("family_links")
      .select("senior_user_id")
      .eq("family_user_id", familyUserId)
      .limit(5);
    senior =
      (links ?? [])
        .map((l: any) => l.senior_user_id)
        .find((id: string) => id !== familyUserId) ?? null;
    if (!senior) return res.status(200).json({ seniorUserId: null, seniorName: null, latest: null });
  }
  const { data: u } = await supabaseAdmin
    .from("users")
    .select("display_name")
    .eq("line_user_id", senior)
    .single();
  const { data } = await supabaseAdmin
    .from("mimamori_welfare_checks")
    .select("id, status, response, sent_at, responded_at")
    .eq("senior_user_id", senior)
    .order("sent_at", { ascending: false })
    .limit(1);
  return res
    .status(200)
    .json({ seniorUserId: senior, seniorName: u?.display_name ?? null, latest: data?.[0] ?? null });
}
