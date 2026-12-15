import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createConfirmationSignature, verifyConfirmationSignature } from "../src/lib/confirmation-link";

async function source(path: string) {
  return readFile(new URL(path, import.meta.url), "utf8");
}

test("new confirmation links separate preview GET from human-intent POST", async () => {
  const confirm = await source("../src/pages/api/confirm.ts");
  const notify = await source("../src/pages/api/notify.ts");

  assert.ok(confirm.includes('req.method !== "GET" && req.method !== "POST"'));
  assert.ok(confirm.includes('<form method="post"'));
  assert.ok(confirm.includes('"consume_confirmation_token"'));
  assert.ok(confirm.indexOf('if (tokenRow && req.method === "GET")') <
            confirm.indexOf('if (tokenRow && req.method === "POST")'));
  assert.ok(notify.includes('"issue_confirmation_token"'));
});

test("proxy consent remains pending until the verified senior approves it", async () => {
  const consent = await source("../src/pages/api/consent.ts");
  assert.ok(consent.includes('status: relation === "proxy" ? "pending" : "active"'));
  assert.ok(consent.includes('"activate_proxy_consent"'));
  assert.ok(consent.includes("verifyLineSubject(req, seniorUserId)"));
});

test("audit evidence is immutable to the application role", async () => {
  const migration = await source("../db/20260927_production_readiness.sql");
  assert.ok(migration.includes("revoke update, delete on table public.mimamori_audit_logs from service_role"));
});

test("AWS escalation retry uses a conditional failed-to-pending claim", async () => {
  const escalator = await source("../aws/escalator/index.mjs");
  assert.ok(escalator.includes("delivery_status=eq.failed"));
  assert.ok(escalator.includes('body: JSON.stringify({ delivery_status: "pending" })'));
  assert.ok(escalator.includes("Array.isArray(reclaimed) && reclaimed.length > 0"));
  assert.ok(!escalator.includes('["pending", "failed"].includes'));
});

test("DB CI exercises the complete canonical schema", async () => {
  const ci = await source("../.github/workflows/ci.yml");
  for (const path of [
    "supabase-schema.sql",
    "db/migrations_v1.9.sql",
    "db/20260731_aws_snow_ai.sql",
    "db/20260927_atomic_invariants.sql",
    "db/20260927_production_readiness.sql",
    "db/test_20260927_production_readiness.sql",
  ]) {
    assert.ok(ci.includes(path), `CI must include ${path}`);
  }
});


test("confirmation nonce is HMAC-bound and rejects token tampering", () => {
  const secret = "test-secret-with-enough-entropy";
  const now = 1_800_000_000_000;
  const nonce = "nonce-A";
  const { expiresAt, signature } = createConfirmationSignature(
    "senior", "family", secret, now, 60, nonce
  );
  assert.equal(
    verifyConfirmationSignature("senior", "family", expiresAt, signature, secret, now, nonce),
    true
  );
  assert.equal(
    verifyConfirmationSignature("senior", "family", expiresAt, signature, secret, now, "nonce-B"),
    false
  );
});


test("proxy consent fails closed before the pending-consent migration", async () => {
  const consent = await source("../src/pages/api/consent.ts");
  assert.ok(consent.includes("CONSENT_MIGRATION_REQUIRED"));
  assert.ok(!consent.includes('rollout: "legacy-active"'));
});

test("confirmation signing has a dedicated secret with rollout fallback", async () => {
  const confirm = await source("../src/pages/api/confirm.ts");
  const notify = await source("../src/pages/api/notify.ts");
  assert.ok(confirm.includes("CONFIRMATION_LINK_SECRET ?? process.env.NOTIFY_SECRET"));
  assert.ok(notify.includes("process.env.CONFIRMATION_LINK_SECRET ?? expectedSecret"));
});
