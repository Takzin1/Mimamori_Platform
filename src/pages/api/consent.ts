// src/pages/api/consent.ts
//   機能4の前提となる「支援機関への情報提供の同意」。
//   同意（active）が無い対象者は支援機関ダッシュボードに一切表示されない。
//   POST   : 付与 {seniorUserId, orgId, byUserId}
//            byUserId=本人 → self / byUserId=紐付いた家族 → proxy（本人へLINEで通知）
//   DELETE : 撤回 {seniorUserId, orgId, byUserId}（本人・付与者・家族が可能。即時反映）
//   GET    : ?seniorUserId= 同意一覧（本人/家族の管理画面用）
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { pushLine } from "@/lib/mimamori-server";
import { audit, isFamilyOf } from "@/lib/v19-server";
import { LineAuthError, verifyLineSubject } from "@/lib/line-auth";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === "POST") return await grant(req, res);
    if (req.method === "PUT") return await approveProxy(req, res);
    if (req.method === "DELETE") return await revoke(req, res);
    if (req.method === "GET") return await list(req, res);
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("Consent API error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

async function relationOf(seniorUserId: string, byUserId: string) {
  if (seniorUserId === byUserId) return "self" as const;
  if (await isFamilyOf(seniorUserId, byUserId)) return "proxy" as const;
  return null;
}

async function grant(req: NextApiRequest, res: NextApiResponse) {
  const { seniorUserId, orgId, byUserId } = req.body as Record<string, string | undefined>;
  if (!seniorUserId || !orgId || !byUserId)
    return res.status(400).json({ error: "seniorUserId, orgId, byUserId are required" });

  try {
    await verifyLineSubject(req, byUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const relation = await relationOf(seniorUserId, byUserId);
  if (!relation) return res.status(403).json({ error: "同意を付与できるのは本人または家族のみです" });

  const { data: org } = await supabaseAdmin
    .from("mimamori_orgs")
    .select("id, name")
    .eq("id", orgId)
    .single();
  if (!org) return res.status(404).json({ error: "支援機関が見つかりません" });

  const { data: existing } = await supabaseAdmin
    .from("mimamori_consents")
    .select("id, status")
    .eq("senior_user_id", seniorUserId)
    .eq("org_id", orgId)
    .in("status", ["active", "pending"])
    .limit(1);
  if (existing && existing.length > 0) {
    return res.status(200).json({ ok: true, already: true, status: existing[0].status });
  }

  const { data, error } = await supabaseAdmin
    .from("mimamori_consents")
    .insert({
      senior_user_id: seniorUserId,
      org_id: orgId,
      granted_by: byUserId,
      granted_relation: relation,
      status: relation === "proxy" ? "pending" : "active",
    })
    .select("id")
    .single();
  if (error) {
    if (relation === "proxy" && error.code === "23514") {
      return res.status(503).json({
        error: "Proxy consent requires the production-readiness DB migration",
        code: "CONSENT_MIGRATION_REQUIRED",
      });
    }
    console.error("consent insert error:", { code: error.code ?? "unknown" });
    return res.status(500).json({ error: "Failed to record" });
  }
  await audit(byUserId, "consent.grant", {
    orgId,
    entityType: "consent",
    entityId: String(data.id),
    detail: { senior_user_id: seniorUserId, relation },
  });

  // 代理付与は本人へ必ず通知（本人が知らないところで共有が始まらないように）
  if (relation === "proxy") {
    try {
      await pushLine(seniorUserId, [
        {
          type: "text",
          text:
            `🤝 ごかぞくから「${org.name}」への情報共有申請が届きました。\n` +
            "共有はまだ始まっていません。ご本人が承認した後に開始されます。",
        },
      ]);
    } catch (e) {
      console.error("consent push error:", e);
    }
  }
  return res.status(200).json({ ok: true, id: data.id, status: relation === "proxy" ? "pending" : "active" });
}

async function revoke(req: NextApiRequest, res: NextApiResponse) {
  const { seniorUserId, orgId, byUserId } = req.body as Record<string, string | undefined>;
  if (!seniorUserId || !orgId || !byUserId)
    return res.status(400).json({ error: "seniorUserId, orgId, byUserId are required" });
  try {
    await verifyLineSubject(req, byUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const relation = await relationOf(seniorUserId, byUserId);
  if (!relation) return res.status(403).json({ error: "撤回できるのは本人または家族のみです" });

  const { error } = await supabaseAdmin
    .from("mimamori_consents")
    .update({ status: "revoked", revoked_at: new Date().toISOString() })
    .eq("senior_user_id", seniorUserId)
    .eq("org_id", orgId)
    .in("status", ["active", "pending"]);
  if (error) {
    console.error("consent revoke error:", error);
    return res.status(500).json({ error: "Failed to revoke" });
  }
  await audit(byUserId, "consent.revoke", {
    orgId,
    entityType: "consent",
    detail: { senior_user_id: seniorUserId },
  });
  return res.status(200).json({ ok: true });
}

async function list(req: NextApiRequest, res: NextApiResponse) {
  const { seniorUserId, byUserId } = req.query as Record<string, string>;
  if (!seniorUserId || !byUserId)
    return res.status(400).json({ error: "seniorUserId and byUserId are required" });
  try {
    await verifyLineSubject(req, byUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  if (!(await relationOf(seniorUserId, byUserId))) {
    return res.status(403).json({ error: "同意一覧を確認できるのは本人または家族のみです" });
  }
  const { data } = await supabaseAdmin
    .from("mimamori_consents")
    .select("id, org_id, granted_relation, status, granted_at, revoked_at")
    .eq("senior_user_id", seniorUserId)
    .order("granted_at", { ascending: false });
  const { data: orgs } = await supabaseAdmin.from("mimamori_orgs").select("id, name, org_type");
  const orgName = new Map((orgs ?? []).map((o: any) => [o.id, o.name]));
  return res.status(200).json({
    consents: (data ?? []).map((c: any) => ({ ...c, org_name: orgName.get(c.org_id) ?? c.org_id })),
    orgs: orgs ?? [],
  });
}


async function approveProxy(req: NextApiRequest, res: NextApiResponse) {
  const { consentId, seniorUserId } = req.body as {
    consentId?: number;
    seniorUserId?: string;
  };
  if (!Number.isSafeInteger(consentId) || !seniorUserId || seniorUserId.length > 128) {
    return res.status(400).json({ error: "consentId and seniorUserId are required" });
  }
  try {
    await verifyLineSubject(req, seniorUserId);
  } catch (error) {
    const status = error instanceof LineAuthError ? error.statusCode : 503;
    return res.status(status).json({ error: "LINE authentication failed" });
  }
  const { data, error } = await supabaseAdmin.rpc("activate_proxy_consent", {
    p_consent_id: consentId,
    p_senior_user_id: seniorUserId,
  });
  if (error) {
    return res.status(503).json({ error: "Proxy consent approval is not available until the DB migration is applied" });
  }
  if (data !== true) {
    return res.status(409).json({ error: "承認待ちの同意が見つかりません" });
  }
  await audit(seniorUserId, "consent.approve_proxy", {
    entityType: "consent",
    entityId: String(consentId),
  });
  return res.status(200).json({ ok: true, status: "active" });
}
