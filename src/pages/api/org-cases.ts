// src/pages/api/org-cases.ts
//   機能4「社協・地域包括支援センター向けダッシュボード」API。
//   認可: mimamori_orgs の staff_key / admin_key（既存 admin-data.ts のパスワード方式を踏襲。
//         本番では実アカウント/SSOへ置換 → docs/INTEGRATION_V19.md）。
//   統制: 同意(active)ゲート必須 / 閲覧も監査ログ記録 / 自動通報なし(運用手順を常時返却) /
//         CSV一括出力は初期無効(403 EXPORT_DISABLED)。
//   POST { action: "list" | "open" | "update" | "history" | "export_csv", ... 共通: orgId, accessKey, staffName }
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import {
  audit,
  authOrg,
  CASE_STATUSES,
  consentedSeniorIds,
  hasActiveConsent,
  OPERATIONAL_NOTICE,
} from "@/lib/v19-server";
import { isMissingRpc, rpcMessage } from "@/lib/supabase-rpc";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const { action, orgId, accessKey, staffName } = req.body as Record<string, any>;

  const auth = await authOrg(orgId, accessKey, staffName);
  if (!auth) return res.status(401).json({ error: "組織ID・アクセスキー・担当者名を確認してください" });
  const actor = `org:${auth.orgId}:${auth.staffName}`;

  try {
    switch (action) {
      case "list":
        return await list(res, auth, actor);
      case "open":
        return await openCase(req, res, auth, actor);
      case "update":
        return await updateCase(req, res, auth, actor);
      case "history":
        return await history(req, res, auth);
      case "export_csv":
        return await exportCsv(res, auth, actor);
      default:
        return res.status(400).json({ error: "unknown action" });
    }
  } catch (err) {
    console.error("org-cases API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

// ---- 一覧: 同意済み対象者のみ。閲覧を監査記録 ----
async function list(res: NextApiResponse, auth: any, actor: string) {
  const consents = await consentedSeniorIds(auth.orgId);
  const ids = [...consents.keys()];

  await audit(actor, "org.view", { orgId: auth.orgId, detail: { subjects: ids.length } });

  if (ids.length === 0) {
    return res.status(200).json({
      rows: [],
      role: auth.role,
      orgName: auth.orgName,
      operationalNotice: OPERATIONAL_NOTICE,
      statuses: CASE_STATUSES,
    });
  }

  // 表示は必要最小限: 表示名 / 最終安否確認 / 未確認時間 / だいじょうぶ？状況 / ケース
  const { data: users } = await supabaseAdmin
    .from("users")
    .select("line_user_id, display_name")
    .in("line_user_id", ids);
  const nameOf = new Map((users ?? []).map((u: any) => [u.line_user_id, u.display_name]));

  const rows = [];
  for (const seniorId of ids) {
    const { data: lastCheckin } = await supabaseAdmin
      .from("checkins")
      .select("checked_in_at")
      .eq("line_user_id", seniorId)
      .order("checked_in_at", { ascending: false })
      .limit(1);
    const last = lastCheckin?.[0]?.checked_in_at ?? null;

    const { data: lastWc } = await supabaseAdmin
      .from("mimamori_welfare_checks")
      .select("status, response, sent_at, responded_at")
      .eq("senior_user_id", seniorId)
      .order("sent_at", { ascending: false })
      .limit(1);

    const { data: openCases } = await supabaseAdmin
      .from("mimamori_cases")
      .select("id, status, assignee, note, updated_at")
      .eq("org_id", auth.orgId)
      .eq("senior_user_id", seniorId)
      .not("status", "in", "(resolved,false_alarm)")
      .order("updated_at", { ascending: false })
      .limit(1);

    rows.push({
      seniorUserId: seniorId,
      displayName: nameOf.get(seniorId) ?? "（表示名未設定）",
      consentRelation: consents.get(seniorId)?.granted_relation ?? "self",
      lastConfirmedAt: last,
      unconfirmedHours: last
        ? Math.floor((Date.now() - new Date(last).getTime()) / 3600000)
        : null,
      latestWelfare: lastWc?.[0] ?? null,
      case: openCases?.[0] ?? null,
    });
  }
  // 未確認が長い順（記録なしは先頭）
  rows.sort(
    (a, b) => (b.unconfirmedHours ?? Number.MAX_SAFE_INTEGER) - (a.unconfirmedHours ?? Number.MAX_SAFE_INTEGER)
  );
  return res.status(200).json({
    rows,
    role: auth.role,
    orgName: auth.orgName,
    operationalNotice: OPERATIONAL_NOTICE,
    statuses: CASE_STATUSES,
  });
}

// ---- ケース起票 ----
async function openCase(req: NextApiRequest, res: NextApiResponse, auth: any, actor: string) {
  const { seniorUserId } = req.body as { seniorUserId?: string };
  if (!seniorUserId || seniorUserId.length > 128)
    return res.status(400).json({ error: "seniorUserId is required" });

  const { data: rpcRows, error: rpcError } = await supabaseAdmin.rpc(
    "open_org_case_atomic",
    {
      p_org_id: auth.orgId,
      p_senior_user_id: seniorUserId,
      p_opened_by: auth.staffName,
    }
  );

  if (!rpcError) {
    const row = Array.isArray(rpcRows) ? rpcRows[0] : null;
    if (
      !row ||
      typeof row.case_id !== "number" ||
      typeof row.created !== "boolean"
    ) {
      console.error("Atomic case open returned an unexpected result shape");
      return res.status(500).json({ error: "Failed to open case" });
    }
    if (!row.created) {
      return res.status(409).json({
        error: "未解決のケースが既にあります",
        caseId: row.case_id,
      });
    }

    await audit(actor, "case.open", {
      orgId: auth.orgId,
      entityType: "case",
      entityId: String(row.case_id),
      detail: { senior_user_id: seniorUserId },
    });
    return res.status(200).json({ ok: true, caseId: row.case_id });
  }

  if (!isMissingRpc(rpcError, "open_org_case_atomic")) {
    const message = rpcMessage(rpcError);
    if (message.includes("no_active_consent")) {
      return res.status(403).json({ error: "同意のない対象者です", code: "NO_CONSENT" });
    }
    console.error("Atomic case open failed", {
      code: (rpcError as { code?: string }).code ?? "unknown",
    });
    return res.status(500).json({ error: "Failed to open case" });
  }

  // Migration not applied yet: preserve the previous application-level guard.
  if (!(await hasActiveConsent(auth.orgId, seniorUserId))) {
    return res.status(403).json({ error: "同意のない対象者です", code: "NO_CONSENT" });
  }
  const { data: dup, error: dupError } = await supabaseAdmin
    .from("mimamori_cases")
    .select("id")
    .eq("org_id", auth.orgId)
    .eq("senior_user_id", seniorUserId)
    .not("status", "in", "(resolved,false_alarm)")
    .limit(1);
  if (dupError) throw dupError;
  if (dup && dup.length > 0)
    return res.status(409).json({ error: "未解決のケースが既にあります", caseId: dup[0].id });

  const { data, error } = await supabaseAdmin
    .from("mimamori_cases")
    .insert({ org_id: auth.orgId, senior_user_id: seniorUserId, opened_by: auth.staffName })
    .select("id")
    .single();
  if (error) {
    console.error("case open error:", { code: error.code ?? "unknown" });
    return res.status(500).json({ error: "Failed to open case" });
  }
  await audit(actor, "case.open", {
    orgId: auth.orgId,
    entityType: "case",
    entityId: String(data.id),
    detail: { senior_user_id: seniorUserId },
  });
  return res.status(200).json({ ok: true, caseId: data.id });
}

// ---- ケース更新（enum検証・前後差分を監査記録・同意撤回後は不可） ----
async function updateCase(req: NextApiRequest, res: NextApiResponse, auth: any, actor: string) {
  const { caseId, status, assignee, note } = req.body as Record<string, any>;
  if (!Number.isSafeInteger(caseId) || caseId <= 0)
    return res.status(400).json({ error: "caseId is required" });
  if (status && !CASE_STATUSES.includes(status))
    return res.status(400).json({ error: `status は ${CASE_STATUSES.join("/")} のいずれかです` });
  if (typeof assignee === "string" && assignee.length > 100)
    return res.status(400).json({ error: "担当者名は100文字以内です" });
  if (typeof note === "string" && note.length > 2000)
    return res.status(400).json({ error: "メモは2000文字以内です" });

  const { data: before } = await supabaseAdmin
    .from("mimamori_cases")
    .select("*")
    .eq("id", caseId)
    .eq("org_id", auth.orgId) // 組織分離: 自組織のケースのみ
    .single();
  if (!before) return res.status(404).json({ error: "ケースが見つかりません" });
  if (!(await hasActiveConsent(auth.orgId, before.senior_user_id))) {
    return res.status(403).json({ error: "同意が撤回されています", code: "NO_CONSENT" });
  }

  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (status) patch.status = status;
  if (assignee !== undefined) patch.assignee = assignee || null;
  if (note !== undefined) patch.note = note || null;

  const { error } = await supabaseAdmin
    .from("mimamori_cases")
    .update(patch)
    .eq("id", caseId)
    .eq("org_id", auth.orgId);
  if (error) {
    console.error("case update error:", error);
    return res.status(500).json({ error: "Failed to update case" });
  }
  await audit(actor, "case.update", {
    orgId: auth.orgId,
    entityType: "case",
    entityId: String(caseId),
    detail: {
      before: { status: before.status, assignee: before.assignee, note: before.note },
      after: { status: patch.status ?? before.status, assignee: patch.assignee ?? before.assignee, note: patch.note ?? before.note },
    },
  });
  return res.status(200).json({ ok: true });
}

// ---- 変更履歴（監査ログから） ----
async function history(req: NextApiRequest, res: NextApiResponse, auth: any) {
  const { caseId } = req.body as { caseId?: number };
  if (typeof caseId !== "number" || !Number.isSafeInteger(caseId) || caseId <= 0)
    return res.status(400).json({ error: "caseId is required" });
  const { data } = await supabaseAdmin
    .from("mimamori_audit_logs")
    .select("actor, action, detail, created_at")
    .eq("org_id", auth.orgId)
    .eq("entity_type", "case")
    .eq("entity_id", String(caseId))
    .order("created_at", { ascending: false })
    .limit(50);
  return res.status(200).json({ history: data ?? [] });
}

// ---- CSV一括出力（初期状態で無効。有効化しても管理者ロール限定＋監査記録） ----
async function exportCsv(res: NextApiResponse, auth: any, actor: string) {
  if (process.env.ENABLE_CSV_EXPORT !== "true") {
    return res
      .status(403)
      .json({ error: "CSV出力は無効化されています（環境変数 ENABLE_CSV_EXPORT で解禁）", code: "EXPORT_DISABLED" });
  }
  if (auth.role !== "org_admin") {
    return res.status(403).json({ error: "CSV出力は管理者のみ利用できます" });
  }
  const consents = await consentedSeniorIds(auth.orgId);
  const { data: cases } = await supabaseAdmin
    .from("mimamori_cases")
    .select("*")
    .eq("org_id", auth.orgId)
    .in("senior_user_id", [...consents.keys(), "__none__"]);
  await audit(actor, "org.export_csv", { orgId: auth.orgId, detail: { rows: cases?.length ?? 0 } });
  const header = "case_id,senior_user_id,status,assignee,opened_at,updated_at";
  const lines = (cases ?? []).map((c: any) =>
    [c.id, c.senior_user_id, c.status, c.assignee ?? "", c.opened_at, c.updated_at]
      .map((v) => `"${String(v).replaceAll('"', '""')}"`)
      .join(",")
  );
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  return res.status(200).send([header, ...lines].join("\n"));
}
