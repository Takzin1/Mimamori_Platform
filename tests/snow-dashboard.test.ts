import assert from "node:assert/strict";
import test from "node:test";
import {
  DashboardReport,
  elapsedLabel,
  escapeCsvCell,
  filterDashboardReports,
} from "../src/lib/snow-dashboard";

const reports: DashboardReport[] = [
  {
    id: 1,
    name: "佐藤さん",
    area: "長岡",
    items: ["暖房不可"],
    other_text: "ストーブつかね",
    normalized_text: "ストーブがつきません",
    short_summary: "暖房を使用できない",
    response_status: "pending",
    triage_level: "urgent_confirmation",
    created_at: "2026-08-01T00:00:00.000Z",
  },
  {
    id: 2,
    name: "鈴木さん",
    area: "新潟",
    items: ["除雪要請"],
    other_text: null,
    normalized_text: null,
    short_summary: "玄関前の除雪が必要",
    response_status: "in_progress",
    triage_level: "priority",
    created_at: "2026-08-01T02:00:00.000Z",
  },
  {
    id: 3,
    name: "田中さん",
    area: "会津",
    items: ["食料不足"],
    other_text: null,
    normalized_text: null,
    short_summary: "食料支援を完了",
    response_status: "resolved",
    triage_level: "normal",
    created_at: "2026-08-01T03:00:00.000Z",
  },
];

test("要対応フィルターは完了案件を除外する", () => {
  const result = filterDashboardReports(reports, {
    status: "open",
    triage: "all",
    area: "all",
    query: "",
  });
  assert.deepEqual(
    result.map((report) => report.id),
    [1, 2],
  );
});

test("標準語・地区・氏名を横断検索できる", () => {
  const result = filterDashboardReports(reports, {
    status: "all",
    triage: "all",
    area: "all",
    query: "ストーブがつきません",
  });
  assert.deepEqual(
    result.map((report) => report.id),
    [1],
  );
});

test("CSVセルはカンマと引用符を安全に囲む", () => {
  assert.equal(escapeCsvCell('会津,「雪"多い」'), '"会津,「雪""多い」"');
});

test("経過時間を行政画面向けに表示する", () => {
  assert.equal(
    elapsedLabel(
      "2026-08-01T00:00:00.000Z",
      Date.parse("2026-08-01T02:05:00.000Z"),
    ),
    "2時間5分経過",
  );
});
