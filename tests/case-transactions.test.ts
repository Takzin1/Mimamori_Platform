import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function source(path: string) {
  return readFile(new URL(path, import.meta.url), "utf8");
}

test("snow case transitions are atomic and row-locked", async () => {
  const sql = await source("../db/20260731_aws_snow_ai.sql");

  assert.ok(
    sql.includes("create or replace function public.transition_snow_case("),
    "atomic case transition RPC must exist",
  );
  assert.ok(sql.includes("for update;"), "case row must be locked before transition");
  assert.ok(
    sql.includes("v_case.updated_at is distinct from p_expected_updated_at"),
    "updated_at must be used as an optimistic concurrency version",
  );
  assert.ok(
    sql.includes("insert into public.snow_case_events"),
    "audit event must be written inside the same database function",
  );
  assert.ok(sql.includes("case_claimed"));
  assert.ok(sql.includes("case_handed_off"));
  assert.ok(sql.includes("case_completed"));
  assert.ok(sql.includes("case_reopened"));
  assert.ok(sql.includes("invalid_transition"), "invalid state jumps must be rejected");
});

test("snow admin API uses the transaction RPC instead of split update/event writes", async () => {
  const api = await source("../src/pages/api/snow-admin.ts");

  assert.ok(api.includes('supabaseAdmin.rpc('));
  assert.ok(api.includes('"transition_snow_case"'));
  assert.ok(api.includes("p_expected_updated_at: expectedUpdatedAt"));
  assert.ok(api.includes('return res.status(409).json({'));
  assert.ok(!api.includes('.from("snow_reports")\n        .update(patch)'));
  assert.ok(!api.includes('auditLogged: !eventError'));
});

test("snow admin UI sends the case version and recovers from concurrent updates", async () => {
  const ui = await source("../src/pages/admin-snow.tsx");

  assert.ok(ui.includes("updated_at: string;"));
  assert.ok(ui.includes("expectedStatus: report.response_status"));
  assert.ok(ui.includes("expectedAssignee: report.assigned_to"));
  assert.ok(ui.includes("expectedUpdatedAt: report.updated_at"));
  assert.ok(ui.includes("response.status === 409"));
  assert.ok(
    ui.includes("他の担当者が先にこの案件を更新しました。最新状態を読み込みました。"),
  );
  assert.ok(ui.includes("この案件を引き継ぐ"));
  assert.ok(ui.includes('resolved: "支援完了"'));
});
