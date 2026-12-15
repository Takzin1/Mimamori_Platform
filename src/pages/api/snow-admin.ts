import { randomUUID } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { isPlaceholderSecret, secretMatches } from "@/lib/server-secret";

const CATEGORY_LABELS: Record<string, string> = {
  need_snow_removal: "除雪要請",
  snow_blocked_entrance: "玄関埋没",
  lack_kerosene: "灯油不足",
  lack_food: "食料不足",
  lack_medicine: "薬不足",
  power_outage: "停電",
  water_outage: "断水",
  heating_problem: "暖房不可",
  cannot_go_hospital: "通院不可",
  cannot_contact_family: "家族と連絡不可",
};

const CATEGORY_KEYS = Object.keys(CATEGORY_LABELS);
const VALID_STATUSES = new Set(["pending", "in_progress", "resolved"]);

type SnowReportRow = {
  id: number;
  senior_user_id: string;
  area: string | null;
  response_status: "pending" | "in_progress" | "resolved";
  triage_level: "normal" | "priority" | "urgent_confirmation";
  assigned_to: string | null;
  acknowledged_at: string | null;
  updated_at: string;
  created_at: string;
  ai_mode: "bedrock" | "fallback" | "not_used";
  [key: string]: unknown;
};

type SnowCaseTransitionResult = {
  ok?: boolean;
  conflict?: boolean;
  notFound?: boolean;
  invalid?: boolean;
  reason?: string;
  eventType?: string;
  status?: string;
  assignee?: string | null;
  updatedAt?: string;
  currentStatus?: string;
  currentAssignee?: string | null;
  currentUpdatedAt?: string;
};

type CaseEventRow = {
  id: number;
  report_id: number;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  delivery_status: "pending" | "sent" | "failed" | null;
  detail: Record<string, unknown> | null;
  created_at: string;
};

function minutesSince(value: string, now: number): number {
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp)
    ? Math.max(0, Math.floor((now - timestamp) / 60000))
    : 0;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { password, action } = req.body as {
    password?: string;
    action?: string;
  };
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword || isPlaceholderSecret(adminPassword))
    return res.status(503).json({ error: "Admin authentication not configured" });
  if (!secretMatches(password, adminPassword)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    if (action === "update") {
      const {
        reportId,
        status,
        note,
        responderName,
        expectedStatus,
        expectedAssignee,
        expectedUpdatedAt,
      } = req.body as {
        reportId?: number;
        status?: string;
        note?: string;
        responderName?: string;
        expectedStatus?: string;
        expectedAssignee?: string | null;
        expectedUpdatedAt?: string;
      };

      if (
        !Number.isInteger(reportId) ||
        !status ||
        !VALID_STATUSES.has(status) ||
        !expectedStatus ||
        !VALID_STATUSES.has(expectedStatus) ||
        typeof expectedUpdatedAt !== "string" ||
        !Number.isFinite(new Date(expectedUpdatedAt).getTime())
      ) {
        return res.status(400).json({ error: "bad params" });
      }

      const actor = responderName?.trim().slice(0, 100) || "";
      if (status !== "pending" && !actor) {
        return res.status(400).json({ error: "responderName is required" });
      }

      const normalizedNote =
        typeof note === "string" ? note.trim().slice(0, 500) : "";

      const { data, error: transitionError } = await supabaseAdmin.rpc(
        "transition_snow_case",
        {
          p_report_id: reportId,
          p_expected_status: expectedStatus,
          p_expected_assignee:
            typeof expectedAssignee === "string" ? expectedAssignee : null,
          p_expected_updated_at: expectedUpdatedAt,
          p_next_status: status,
          p_actor: actor || null,
          p_note: normalizedNote || null,
          p_event_key: `admin:${randomUUID()}`,
        },
      );
      if (transitionError) throw transitionError;

      const result = (data ?? {}) as SnowCaseTransitionResult;
      if (result.conflict) {
        return res.status(409).json({
          error: "case_conflict",
          currentStatus: result.currentStatus ?? null,
          currentAssignee: result.currentAssignee ?? null,
          currentUpdatedAt: result.currentUpdatedAt ?? null,
        });
      }
      if (result.notFound) {
        return res.status(404).json({ error: "report not found" });
      }
      if (!result.ok) {
        return res.status(400).json({
          error: result.reason || "transition rejected",
        });
      }

      return res.status(200).json({
        ok: true,
        eventType: result.eventType ?? "case_updated",
        status: result.status ?? status,
        assignee: result.assignee ?? null,
        updatedAt: result.updatedAt ?? null,
      });
    }

    if (action !== "data")
      return res.status(400).json({ error: "unknown action" });

    const { data: reportRows, error: reportError } = await supabaseAdmin
      .from("snow_reports")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (reportError) throw reportError;
    const reports = (reportRows ?? []) as SnowReportRow[];

    const userIds = [
      ...new Set(reports.map((report) => report.senior_user_id)),
    ];
    const userMap = new Map<string, { name: string; area: string | null }>();
    if (userIds.length > 0) {
      const { data: users, error: userError } = await supabaseAdmin
        .from("users")
        .select("line_user_id, display_name, area")
        .in("line_user_id", userIds);
      if (userError) throw userError;
      for (const user of users ?? []) {
        userMap.set(user.line_user_id, {
          name: user.display_name || "（名前未設定）",
          area: user.area || null,
        });
      }
    }

    const reportIds = reports.map((report) => report.id);
    const eventMap = new Map<number, CaseEventRow[]>();
    if (reportIds.length > 0) {
      const { data: eventRows, error: eventError } = await supabaseAdmin
        .from("snow_case_events")
        .select(
          "id, report_id, event_type, actor_type, actor_id, delivery_status, detail, created_at",
        )
        .in("report_id", reportIds)
        .order("created_at", { ascending: false })
        .limit(500);
      if (eventError) throw eventError;
      for (const event of (eventRows ?? []) as CaseEventRow[]) {
        const events = eventMap.get(event.report_id) ?? [];
        if (events.length < 8) events.push(event);
        eventMap.set(event.report_id, events);
      }
    }

    const list = reports.map((report) => {
      const user = userMap.get(report.senior_user_id);
      return {
        ...report,
        name: user?.name ?? "（名前未設定）",
        area: report.area || user?.area || null,
        items: CATEGORY_KEYS.filter((key) => Boolean(report[key])).map(
          (key) => CATEGORY_LABELS[key],
        ),
        events: eventMap.get(report.id) ?? [],
      };
    });

    const openList = list.filter(
      (report) => report.response_status !== "resolved",
    );
    const pendingList = list.filter(
      (report) => report.response_status === "pending",
    );
    const categoryCounts: Record<string, number> = {};
    for (const key of CATEGORY_KEYS) {
      categoryCounts[CATEGORY_LABELS[key]] = openList.filter((report) =>
        Boolean((report as unknown as Record<string, unknown>)[key]),
      ).length;
    }

    const areas = new Map<
      string,
      { area: string; total: number; pending: number; critical: number }
    >();
    for (const report of list) {
      const key = report.area || "（地区未設定）";
      const area = areas.get(key) ?? {
        area: key,
        total: 0,
        pending: 0,
        critical: 0,
      };
      area.total += 1;
      if (report.response_status !== "resolved") {
        area.pending += 1;
        if (report.triage_level === "urgent_confirmation") area.critical += 1;
      }
      areas.set(key, area);
    }
    const areaSummary = [...areas.values()].map((area) => {
      const score = area.pending + 2 * area.critical;
      const risk =
        score >= 6 ? "緊急" : score >= 4 ? "高" : score >= 2 ? "中" : "低";
      return { ...area, risk };
    });
    areaSummary.sort(
      (a, b) => b.pending + 2 * b.critical - (a.pending + 2 * a.critical),
    );

    const now = Date.now();
    const jstNow = new Date(now + 9 * 3600000);
    const jstToday = new Date(
      Date.UTC(
        jstNow.getUTCFullYear(),
        jstNow.getUTCMonth(),
        jstNow.getUTCDate(),
      ) -
        9 * 3600000,
    ).toISOString();
    const todayCount = list.filter(
      (report) => report.created_at >= jstToday,
    ).length;
    const oldestOpenMinutes = openList.reduce(
      (max, report) => Math.max(max, minutesSince(report.created_at, now)),
      0,
    );
    const bedrockCount = list.filter(
      (report) => report.ai_mode === "bedrock",
    ).length;
    const fallbackCount = list.filter(
      (report) => report.ai_mode === "fallback",
    ).length;
    const aiProcessedCount = bedrockCount + fallbackCount;

    const summaryLines: string[] = [];
    const topAreas = areaSummary.filter((area) => area.pending > 0).slice(0, 3);
    if (list.length === 0) {
      summaryLines.push("現在、雪害・物資不足の報告はありません。");
    } else {
      summaryLines.push(
        `本日${todayCount}件、現在の要対応は${openList.length}件です。`,
      );
      for (const area of topAreas) {
        summaryLines.push(
          `${area.area}：要対応${area.pending}件（至急確認${area.critical}件）／リスク「${area.risk}」`,
        );
      }
      const priority = openList
        .filter((report) => report.triage_level === "urgent_confirmation")
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(0, 3);
      if (priority.length > 0) {
        summaryLines.push(
          `最優先：${priority.map((report) => `${report.name}（${report.items.join("・") || "自由記述"}）`).join("、")}`,
        );
      }
      summaryLines.push(
        "AIは整理を支援し、優先度と対応判断は人が引き受けます。",
      );
    }

    return res.status(200).json({
      summary: {
        total: list.length,
        pending: pendingList.length,
        inProgress: list.filter(
          (report) => report.response_status === "in_progress",
        ).length,
        resolved: list.filter((report) => report.response_status === "resolved")
          .length,
        today: todayCount,
        urgentOpen: openList.filter(
          (report) => report.triage_level === "urgent_confirmation",
        ).length,
        priorityOpen: openList.filter(
          (report) => report.triage_level === "priority",
        ).length,
        unassignedOpen: openList.filter((report) => !report.assigned_to).length,
        oldestOpenMinutes,
        bedrockCount,
        fallbackCount,
        bedrockRate: aiProcessedCount
          ? Math.round((bedrockCount / aiProcessedCount) * 100)
          : 0,
      },
      categoryCounts,
      areaSummary,
      reports: list.slice(0, 100),
      operationsSummary: summaryLines.join("\n"),
      generatedAt: new Date(now).toISOString(),
    });
  } catch (error) {
    console.error("Snow admin error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
}
