// src/lib/v19-server.ts
//   v1.9（家族・地域連携）の共通サーバーヘルパー。
//   既存の mimamori-server.ts / supabaseAdmin の流儀を踏襲し、既存コードは変更しない。
import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { isPlaceholderSecret, secretMatches } from "@/lib/server-secret";

export const CASE_STATUSES = [
  "unconfirmed",
  "confirmed",
  "contacting_subject",
  "contacting_family",
  "org_responding",
  "resolved",
  "false_alarm",
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CASE_STATUS_LABELS: Record<CaseStatus, string> = {
  unconfirmed: "未確認",
  confirmed: "確認済み",
  contacting_subject: "本人へ連絡中",
  contacting_family: "家族へ確認中",
  org_responding: "支援機関対応中",
  resolved: "解決",
  false_alarm: "誤通知",
};

export const OPERATIONAL_NOTICE =
  "このダッシュボードは警察・消防・救急への自動通報を行いません。" +
  "緊急が疑われる場合は、電話での本人確認 → 家族への連絡 → 必要に応じて担当者の判断で公的窓口(119/110等)へ連絡してください。";

// ---------- トークン ----------
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newInviteToken = () => randomBytes(32).toString("base64url"); // 256bit

// ---------- 監査ログ（追記のみ・失敗しても本処理は止めない） ----------
export async function audit(
  actor: string,
  action: string,
  opts: {
    orgId?: string;
    entityType?: string;
    entityId?: string;
    detail?: Record<string, unknown>;
  } = {}
): Promise<void> {
  const { error } = await supabaseAdmin.from("mimamori_audit_logs").insert({
    actor,
    org_id: opts.orgId ?? null,
    action,
    entity_type: opts.entityType ?? null,
    entity_id: opts.entityId != null ? String(opts.entityId) : null,
    detail: opts.detail ?? null,
  });
  if (error) console.error("audit insert error:", error);
}

// ---------- 家族関係 ----------
// family_links に senior→family の行があるか（双方向行運用のため向きどおりに見る）
export async function isFamilyOf(
  seniorUserId: string,
  familyUserId: string
): Promise<boolean> {
  const { count, error } = await supabaseAdmin
    .from("family_links")
    .select("id", { count: "exact", head: true })
    .eq("senior_user_id", seniorUserId)
    .eq("family_user_id", familyUserId);
  if (error) throw error;
  return (count ?? 0) > 0;
}

// ---------- 支援機関の認可 ----------
export type OrgAuth = {
  orgId: string;
  orgName: string;
  role: "staff" | "org_admin";
  staffName: string; // 監査ログ用（actor = `org:${orgId}:${staffName}`）
};

// キー照合。本番では実アカウント/SSOへ置換すること（docs/INTEGRATION_V19.md 参照）。
export async function authOrg(
  orgId?: string,
  accessKey?: string,
  staffName?: string
): Promise<OrgAuth | null> {
  const normalizedOrgId = orgId?.trim() ?? "";
  const normalizedStaffName = staffName?.trim() ?? "";
  if (
    !normalizedOrgId ||
    normalizedOrgId.length > 128 ||
    !accessKey ||
    accessKey.length > 512 ||
    !normalizedStaffName ||
    normalizedStaffName.length > 100
  ) {
    return null;
  }
  const { data, error } = await supabaseAdmin
    .from("mimamori_orgs")
    .select("id, name, staff_key, admin_key")
    .eq("id", normalizedOrgId)
    .single();
  if (error || !data) return null;
  if (
    typeof data.admin_key !== "string" ||
    typeof data.staff_key !== "string" ||
    isPlaceholderSecret(data.admin_key) ||
    isPlaceholderSecret(data.staff_key)
  ) {
    return null;
  }
  const role = secretMatches(accessKey, data.admin_key)
    ? ("org_admin" as const)
    : secretMatches(accessKey, data.staff_key)
      ? ("staff" as const)
      : null;
  if (!role) return null;
  return {
    orgId: data.id,
    orgName: data.name,
    role,
    staffName: normalizedStaffName,
  };
}

// ---------- 同意ゲート ----------
// active な同意がある senior_user_id 集合（この集合の外は組織に一切見せない）
export async function consentedSeniorIds(orgId: string): Promise<Map<string, any>> {
  const { data, error } = await supabaseAdmin
    .from("mimamori_consents")
    .select("senior_user_id, granted_relation, granted_at")
    .eq("org_id", orgId)
    .eq("status", "active");
  if (error) throw error;
  const map = new Map<string, any>();
  for (const c of data ?? []) map.set(c.senior_user_id, c);
  return map;
}

export async function hasActiveConsent(
  orgId: string,
  seniorUserId: string
): Promise<boolean> {
  const { count, error } = await supabaseAdmin
    .from("mimamori_consents")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .eq("senior_user_id", seniorUserId)
    .eq("status", "active");
  if (error) throw error;
  return (count ?? 0) > 0;
}
