import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function source(path: string) {
  return readFile(new URL(path, import.meta.url), "utf8");
}

test("resident write APIs bind claimed LINE ids to verified LIFF users", async () => {
  for (const path of [
    "../src/pages/api/checkin.ts",
    "../src/pages/api/unwell.ts",
    "../src/pages/api/safety.ts",
  ]) {
    const file = await source(path);
    assert.ok(
      file.includes("verifyLineSubject"),
      `${path} must verify the LIFF subject before writing`
    );
  }

  const client = await source("../src/lib/useMimamori.ts");
  assert.ok(
    client.includes('Authorization: `Bearer ${accessToken}`'),
    "resident action client must send the LIFF access token"
  );

  const index = await source("../src/pages/index.tsx");
  assert.ok(
    index.includes('Authorization: `Bearer ${accessToken}`'),
    "checkin flow must send the LIFF access token"
  );
});

test("internal notification and cron endpoints fail closed when secrets are missing", async () => {
  const notify = await source("../src/pages/api/notify.ts");
  assert.ok(notify.includes("!expectedSecret || isPlaceholderSecret(expectedSecret)"));
  assert.ok(notify.includes('secretMatches(req.headers["x-notify-secret"], expectedSecret)'));

  const cron = await source("../src/pages/api/alert-check.ts");
  assert.ok(cron.includes("!cronSecret"));
  assert.ok(cron.includes("!notifySecret"));
  assert.ok(cron.includes("isPlaceholderSecret(cronSecret)"));
  assert.ok(cron.includes('secretMatches(authHeader, `Bearer ${cronSecret}`)'));
});

test("crisis rollcall authenticates the requesting family member", async () => {
  const crisis = await source("../src/pages/api/crisis.ts");
  assert.ok(crisis.includes("verifyLineSubject(req, claimedFamilyUserId)"));
});

test("mimamori_alerts is protected by RLS and direct client grants are revoked", async () => {
  const migration = await source("../db/migrations_v1.9.sql");
  assert.ok(
    migration.includes("alter table mimamori_alerts        enable row level security;")
  );
  assert.ok(migration.includes("REVOKE ALL ON TABLE"));
  assert.ok(migration.includes("mimamori_alerts,"));
  assert.ok(migration.includes("FROM anon, authenticated;"));
});


test("SeniorView waits for a boolean checkin result before showing success", async () => {
  const seniorView = await source("../src/components/SeniorView.tsx");
  const index = await source("../src/pages/index.tsx");

  assert.ok(
    seniorView.includes("onPress: () => Promise<boolean>;"),
    "SeniorView must require an explicit success/failure result from checkin"
  );
  assert.ok(
    seniorView.includes("const ok = await onPress();"),
    "SeniorView must await the checkin result"
  );
  assert.ok(
    seniorView.includes("if (ok) {"),
    "SeniorView must only show success after a successful checkin"
  );
  assert.ok(
    index.includes("const handlePress = useCallback(async (): Promise<boolean> =>"),
    "index checkin handler must implement the boolean contract"
  );
  assert.ok(
    index.includes("if (!res.ok)") && index.includes("return false;"),
    "failed checkins must propagate failure to the UI"
  );
  assert.ok(
    index.includes("return true;"),
    "successful checkins must propagate success to the UI"
  );
});
