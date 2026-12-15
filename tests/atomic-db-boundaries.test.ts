import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { isMissingRpc, rpcMessage } from "../src/lib/supabase-rpc";

async function source(path: string) {
  return readFile(new URL(path, import.meta.url), "utf8");
}

test("RPC fallback is allowed only when PostgREST cannot find the function", () => {
  assert.equal(
    isMissingRpc(
      { code: "PGRST202", message: "Could not find the function public.accept_legacy_pairing" },
      "accept_legacy_pairing"
    ),
    true
  );
  assert.equal(
    isMissingRpc(
      {
        code: "P0001",
        message: "invite_unavailable",
        details: "accept_legacy_pairing raised a business error",
      },
      "accept_legacy_pairing"
    ),
    false
  );
  assert.equal(
    isMissingRpc(
      { code: "08006", message: "connection failure" },
      "accept_legacy_pairing"
    ),
    false
  );
  assert.equal(rpcMessage({ message: "no_active_consent" }), "no_active_consent");
  assert.equal(rpcMessage(null), "");
});

test("atomic migration is transactional and protects all three invariants", async () => {
  const sql = await source("../db/20260927_atomic_invariants.sql");

  assert.ok(sql.includes("begin;"));
  assert.ok(sql.includes("commit;"));
  assert.ok(sql.includes("lock table public.mimamori_cases in share row exclusive mode"));
  assert.ok(sql.includes("mimamori_cases_one_open_per_subject_idx"));
  assert.ok(sql.includes("where status not in ('resolved','false_alarm')"));

  assert.ok(sql.includes("create or replace function public.issue_legacy_invite"));
  assert.ok(sql.includes("for update"));
  assert.ok(sql.includes("create or replace function public.accept_legacy_pairing"));
  assert.ok(sql.includes("on conflict (senior_user_id, family_user_id) do nothing"));

  assert.ok(sql.includes("create or replace function public.open_org_case_atomic"));
  assert.ok(sql.includes("for share"));
  assert.ok(sql.includes("message = 'no_active_consent'"));

  assert.ok(sql.includes("revoke all on function public.issue_legacy_invite"));
  assert.ok(sql.includes("revoke all on function public.accept_legacy_pairing"));
  assert.ok(sql.includes("revoke all on function public.open_org_case_atomic"));
});

test("legacy pairing prefers atomic RPCs and keeps migration-safe fallback", async () => {
  const pair = await source("../src/pages/api/pair.ts");
  const issueRpc = pair.indexOf('"issue_legacy_invite"');
  const issueFallback = pair.indexOf('.from("invite_codes")', issueRpc);
  const acceptRpc = pair.indexOf('"accept_legacy_pairing"');
  const acceptFallback = pair.indexOf('.from("invite_codes")', acceptRpc);

  assert.ok(issueRpc >= 0 && issueFallback > issueRpc);
  assert.ok(acceptRpc >= 0 && acceptFallback > acceptRpc);
  assert.ok(pair.includes('isMissingRpc(rpcError, "issue_legacy_invite")'));
  assert.ok(pair.includes('isMissingRpc(rpcError, "accept_legacy_pairing")'));
});

test("organization case opening prefers atomic RPC and keeps pre-migration fallback", async () => {
  const api = await source("../src/pages/api/org-cases.ts");
  const rpc = api.indexOf('"open_org_case_atomic"');
  const fallbackConsent = api.indexOf("hasActiveConsent(auth.orgId, seniorUserId)", rpc);
  const fallbackInsert = api.indexOf('.from("mimamori_cases")', fallbackConsent);

  assert.ok(rpc >= 0);
  assert.ok(fallbackConsent > rpc);
  assert.ok(fallbackInsert > fallbackConsent);
  assert.ok(api.includes('isMissingRpc(rpcError, "open_org_case_atomic")'));
  assert.ok(api.includes('message.includes("no_active_consent")'));
});

test("CI executes the SQL against PostgreSQL 17 instead of relying on text-only checks", async () => {
  const workflow = await source("../.github/workflows/ci.yml");
  assert.ok(workflow.includes("db-invariants:"));
  assert.ok(workflow.includes("image: postgres:17"));
  assert.ok(workflow.includes("db/20260927_atomic_invariants.sql"));
  assert.ok(workflow.includes("db/test_20260927_atomic_invariants.sql"));
});
