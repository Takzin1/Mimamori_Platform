import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

const REGION = process.env.AWS_REGION;
const SECRET_ID = process.env.ESCALATOR_SECRET_ID;
const ADMIN_DASHBOARD_URL = process.env.ADMIN_DASHBOARD_URL ?? "";
const secrets = new SecretsManagerClient({ region: REGION });
let cachedConfig;

const SLA_MINUTES = {
  urgent_confirmation: 10,
  priority: 30,
  normal: 120,
};
const TRIAGE_LABEL = {
  urgent_confirmation: "至急確認",
  priority: "優先",
  normal: "通常",
};

async function getConfig() {
  if (cachedConfig) return cachedConfig;
  if (!SECRET_ID) throw new Error("secret_id_not_configured");
  const result = await secrets.send(new GetSecretValueCommand({ SecretId: SECRET_ID }));
  if (!result.SecretString) throw new Error("secret_value_missing");
  const config = JSON.parse(result.SecretString);
  if (!/^https:\/\/.+\.supabase\.co$/.test(config.supabaseUrl ?? "") ||
      typeof config.supabaseServiceRoleKey !== "string" || config.supabaseServiceRoleKey.length < 20 ||
      typeof config.lineChannelAccessToken !== "string" || config.lineChannelAccessToken.length < 20 ||
      !Array.isArray(config.adminLineUserIds) || config.adminLineUserIds.length === 0 ||
      config.adminLineUserIds.some((id) => typeof id !== "string" || !id)) {
    throw new Error("secret_shape_invalid");
  }
  cachedConfig = config;
  return cachedConfig;
}

async function supabaseRequest(config, path, options = {}) {
  const response = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(8000),
    headers: {
      apikey: config.supabaseServiceRoleKey,
      Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`supabase_http_${response.status}`);
  return text ? JSON.parse(text) : null;
}

async function claimEvent(config, reportId, eventKey, detail) {
  const inserted = await supabaseRequest(config, "snow_case_events", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({
      report_id: reportId,
      event_type: "escalation_due",
      event_key: eventKey,
      actor_type: "system",
      delivery_status: "pending",
      detail,
    }),
  });
  if (Array.isArray(inserted) && inserted.length > 0) return true;

  // Existing pending means another invocation already owns delivery.
  // Retry only failed rows, and claim them with one conditional UPDATE.
  const reclaimed = await supabaseRequest(
    config,
    `snow_case_events?report_id=eq.${reportId}` +
      `&event_type=eq.escalation_due&event_key=eq.${encodeURIComponent(eventKey)}` +
      `&delivery_status=eq.failed`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ delivery_status: "pending" }),
    }
  );
  return Array.isArray(reclaimed) && reclaimed.length > 0;
}

async function setDeliveryStatus(config, reportId, eventKey, status) {
  await supabaseRequest(
    config,
    `snow_case_events?report_id=eq.${reportId}` +
      `&event_type=eq.escalation_due&event_key=eq.${encodeURIComponent(eventKey)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ delivery_status: status }),
    }
  );
}

async function pushLine(config, to, text) {
  const response = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${config.lineChannelAccessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ to, messages: [{ type: "text", text }] }),
  });
  if (!response.ok) throw new Error(`line_http_${response.status}`);
}

export async function handler(_event, context) {
  const config = await getConfig();
  const reports = await supabaseRequest(
    config,
    "snow_reports?select=id,triage_level,created_at" +
      "&response_status=eq.pending&order=created_at.asc&limit=500"
  );
  const now = Date.now();
  const overdue = (Array.isArray(reports) ? reports : []).filter((report) => {
    const sla = SLA_MINUTES[report.triage_level];
    return sla && now - new Date(report.created_at).getTime() >= sla * 60000;
  });

  let sent = 0;
  let failed = 0;
  for (const report of overdue) {
    const sla = SLA_MINUTES[report.triage_level];
    const eventKey = `${report.triage_level}:${sla}m`;
    const shouldDeliver = await claimEvent(config, report.id, eventKey, {
      triageLevel: report.triage_level,
      slaMinutes: sla,
    });
    if (!shouldDeliver) continue;

    try {
      if (report.triage_level !== "normal") {
        const message =
          `❄️ 見守りくん 未対応案件の確認\n` +
          `案件 #${report.id} / ${TRIAGE_LABEL[report.triage_level]}\n` +
          `報告から${sla}分以上未対応です。管理画面で引き受けてください。` +
          (ADMIN_DASHBOARD_URL ? `\n${ADMIN_DASHBOARD_URL}` : "");
        await Promise.all(config.adminLineUserIds.map((id) => pushLine(config, id, message)));
      }
      await setDeliveryStatus(config, report.id, eventKey, "sent");
      sent += 1;
    } catch {
      await setDeliveryStatus(config, report.id, eventKey, "failed");
      failed += 1;
    }
  }

  console.info(JSON.stringify({
    requestId: context?.awsRequestId,
    checked: Array.isArray(reports) ? reports.length : 0,
    overdue: overdue.length,
    sent,
    failed,
    status: failed > 0 ? "partial_failure" : "ok",
  }));
  if (failed > 0) throw new Error("escalation_delivery_failed");
  return { checked: Array.isArray(reports) ? reports.length : 0, sent };
}
