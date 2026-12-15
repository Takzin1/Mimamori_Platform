import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { isPlaceholderSecret, secretMatches } from "../src/lib/server-secret";

async function source(path: string) {
  return readFile(new URL(path, import.meta.url), "utf8");
}

test("server secret comparison rejects wrong types, wrong values, and placeholders", () => {
  assert.equal(secretMatches("same-secret", "same-secret"), true);
  assert.equal(secretMatches("wrong-secret", "same-secret"), false);
  assert.equal(secretMatches(["same-secret"], "same-secret"), false);
  assert.equal(secretMatches(undefined, "same-secret"), false);
  assert.equal(secretMatches("anything", ""), false);

  assert.equal(isPlaceholderSecret("CHANGE-ME-staff"), true);
  assert.equal(isPlaceholderSecret("あなたの値を入力"), true);
  assert.equal(isPlaceholderSecret("real-random-secret-123"), false);
});

test("admin and organization boundaries use centralized timing-safe secret checks", async () => {
  for (const path of [
    "../src/pages/api/admin-data.ts",
    "../src/pages/api/snow-admin.ts",
    "../src/pages/api/snow-normalizer-health.ts",
    "../src/pages/api/crisis.ts",
    "../src/lib/v19-server.ts",
  ]) {
    const file = await source(path);
    assert.ok(file.includes("secretMatches"), `${path} must use secretMatches`);
  }

  const org = await source("../src/lib/v19-server.ts");
  assert.ok(org.includes("isPlaceholderSecret(data.admin_key)"));
  assert.ok(org.includes("isPlaceholderSecret(data.staff_key)"));
  assert.ok(org.includes("normalizedStaffName.length > 100"));
});

test("outbound notification calls are bounded by timeouts", async () => {
  for (const path of [
    "../src/lib/mimamori-server.ts",
    "../src/pages/api/notify.ts",
    "../src/pages/api/checkin.ts",
    "../src/pages/api/alert-check.ts",
  ]) {
    const file = await source(path);
    assert.ok(file.includes("fetchWithTimeout"), `${path} must use bounded fetch`);
  }

  const helper = await source("../src/lib/fetch-timeout.ts");
  assert.ok(helper.includes("AbortController"));
  assert.ok(helper.includes("clearTimeout(timer)"));
});

test("notification API reports aggregate delivery without LINE user ids", async () => {
  const notify = await source("../src/pages/api/notify.ts");
  assert.ok(notify.includes("attempted"));
  assert.ok(notify.includes("failed"));
  assert.ok(notify.includes("notify summary"));
  assert.ok(!notify.includes("JSON.stringify(sendResults)"));
  assert.ok(!notify.includes("return { userId: user.line_user_id"));
  assert.ok(notify.includes("sent > 0 ? 207 : 502"));
});

test("cron records alert suppression only after full notification delivery", async () => {
  const cron = await source("../src/pages/api/alert-check.ts");
  assert.ok(cron.includes(".maybeSingle()"));
  assert.ok(cron.includes("if (lastCheckinError) throw lastCheckinError"));
  assert.ok(cron.includes("if (recentAlertError) throw recentAlertError"));
  assert.ok(cron.includes("let fullyDelivered = false"));
  assert.ok(cron.includes("delivery.sent === delivery.attempted"));
  assert.ok(cron.includes("delivery.failed === 0"));
  assert.ok(cron.includes("if (insertError) throw insertError"));
});

test("sensitive operational endpoints disable caching and validate methods", async () => {
  for (const path of [
    "../src/pages/api/admin-data.ts",
    "../src/pages/api/notify.ts",
    "../src/pages/api/alert-check.ts",
    "../src/pages/api/crisis.ts",
    "../src/pages/api/org-cases.ts",
  ]) {
    const file = await source(path);
    assert.ok(file.includes("private, no-store, max-age=0"), `${path} must disable caching`);
  }

  const cron = await source("../src/pages/api/alert-check.ts");
  assert.ok(cron.includes('req.method !== "GET"'));
  assert.ok(cron.includes('"Allow", "GET"'));
});

test("crisis and organization case inputs have explicit size and type bounds", async () => {
  const crisis = await source("../src/pages/api/crisis.ts");
  assert.ok(crisis.includes("label.length > 100"));
  assert.ok(crisis.includes("region.length > 100"));
  assert.ok(crisis.includes("activatedBy.length > 100"));

  const orgCases = await source("../src/pages/api/org-cases.ts");
  assert.ok(orgCases.includes("Number.isSafeInteger(caseId)"));
  assert.ok(orgCases.includes("assignee.length > 100"));
});
