// src/lib/mimamori-server.ts
//   危機モード／体調不良／無事 の共通サーバーヘルパー。
//   既存の supabaseAdmin と LINE設定を再利用（新規クライアントは作らない）。
//
// === 実スキーマ準拠（確認済み） ===
//   users        : キー line_user_id / 表示名 display_name / role('senior'|'family')
//   family_links : senior_user_id <-> family_user_id（どちらも line_user_id を直接保持・双方向行）
//   checkins     : 触らない（体調不良/無事は別テーブル alerts に記録）
//
// === 唯一の確認点 ===
//   LINEチャネルアクセストークンの環境変数名。notify.ts が使っている名前に合わせる。
//   既定 LINE_CHANNEL_ACCESS_TOKEN。違えば下の1行だけ直す。

import { supabaseAdmin } from "@/lib/supabase-admin";
import { fetchWithTimeout } from "@/lib/fetch-timeout";

const LINE_CHANNEL_ACCESS_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN ?? "";

// ---------- LINE push ----------
export async function pushLine(to: string, messages: any[]): Promise<void> {
  if (!LINE_CHANNEL_ACCESS_TOKEN) {
    throw new Error("LINE channel access token is not configured");
  }
  const res = await fetchWithTimeout("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({ to, messages }),
  });
  if (!res.ok) {
    throw new Error(`LINE push failed (${res.status})`);
  }
}

// 複数宛先へ並列送信（1件失敗で全体を止めない）
export async function pushLineMulti(
  tos: string[],
  messages: any[]
): Promise<{ sent: number; failed: number }> {
  const results = await Promise.allSettled(tos.map((to) => pushLine(to, messages)));
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) console.error(`pushLineMulti: ${failed}/${tos.length} 件失敗`);
  return { sent: tos.length - failed, failed };
}

// ---------- 関係解決 ----------
// family_links の値は line_user_id を直接保持しているので join 不要。
// あるシニアを見守る家族の line_user_id 一覧。
export async function getFamilyLineIds(seniorUserId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from("family_links")
    .select("family_user_id")
    .eq("senior_user_id", seniorUserId);
  if (error) throw error;
  return (data ?? []).map((l: any) => l.family_user_id).filter(Boolean);
}

// 全シニアの line_user_id（危機モードの一斉push用）。
export async function getSeniorLineIds(): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select("line_user_id")
    .eq("role", "senior");
  if (error) throw error;
  return (data ?? []).map((u: any) => u.line_user_id).filter(Boolean);
}

// ---------- 連打阻止（サーバー側の最終防衛線） ----------
// 同一シニア・同一 kind の記録が cooldownSec 以内にあれば true（=弾く）。
export async function tooFrequent(
  seniorUserId: string,
  kind: string,
  cooldownSec: number
): Promise<boolean> {
  const since = new Date(Date.now() - cooldownSec * 1000).toISOString();
  const { count, error } = await supabaseAdmin
    .from("mimamori_alerts")
    .select("id", { count: "exact", head: true })
    .eq("senior_user_id", seniorUserId)
    .eq("kind", kind)
    .gte("created_at", since);
  if (error) throw error;
  return (count ?? 0) > 0;
}
