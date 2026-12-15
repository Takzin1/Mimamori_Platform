export type DashboardStatus = "pending" | "in_progress" | "resolved";
export type DashboardTriage = "normal" | "priority" | "urgent_confirmation";

export type DashboardReport = {
  id: number;
  name: string;
  area: string | null;
  items: string[];
  other_text: string | null;
  normalized_text: string | null;
  short_summary: string | null;
  response_status: DashboardStatus;
  triage_level: DashboardTriage;
  created_at: string;
};

export type DashboardFilters = {
  status: "open" | "all" | DashboardStatus;
  triage: "all" | DashboardTriage;
  area: "all" | string;
  query: string;
};

const TRIAGE_RANK: Record<DashboardTriage, number> = {
  urgent_confirmation: 0,
  priority: 1,
  normal: 2,
};

const STATUS_RANK: Record<DashboardStatus, number> = {
  pending: 0,
  in_progress: 1,
  resolved: 2,
};

function searchableText(report: DashboardReport): string {
  return [
    report.name,
    report.area,
    report.items.join(" "),
    report.other_text,
    report.normalized_text,
    report.short_summary,
  ]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase("ja-JP");
}

export function filterDashboardReports<T extends DashboardReport>(
  reports: T[],
  filters: DashboardFilters,
): T[] {
  const query = filters.query.trim().toLocaleLowerCase("ja-JP");

  return reports
    .filter((report) => {
      if (filters.status === "open" && report.response_status === "resolved")
        return false;
      if (
        filters.status !== "all" &&
        filters.status !== "open" &&
        report.response_status !== filters.status
      ) {
        return false;
      }
      if (filters.triage !== "all" && report.triage_level !== filters.triage)
        return false;
      if (
        filters.area !== "all" &&
        (report.area || "（地区未設定）") !== filters.area
      ) {
        return false;
      }
      return !query || searchableText(report).includes(query);
    })
    .sort((a, b) => {
      const statusDifference =
        STATUS_RANK[a.response_status] - STATUS_RANK[b.response_status];
      if (statusDifference !== 0) return statusDifference;

      const triageDifference =
        TRIAGE_RANK[a.triage_level] - TRIAGE_RANK[b.triage_level];
      if (triageDifference !== 0) return triageDifference;

      const aTime = new Date(a.created_at).getTime();
      const bTime = new Date(b.created_at).getTime();
      return a.response_status === "resolved" ? bTime - aTime : aTime - bTime;
    });
}

export function elapsedLabel(createdAt: string, now = Date.now()): string {
  const created = new Date(createdAt).getTime();
  if (!Number.isFinite(created)) return "時刻不明";
  const minutes = Math.max(0, Math.floor((now - created) / 60000));
  if (minutes < 1) return "たった今";
  if (minutes < 60) return `${minutes}分経過`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}時間${minutes % 60}分経過`;
  return `${Math.floor(hours / 24)}日${hours % 24}時間経過`;
}

export function escapeCsvCell(value: unknown): string {
  const normalized = String(value ?? "").replace(/\r?\n/g, " ");
  return `"${normalized.replace(/"/g, '""')}"`;
}
