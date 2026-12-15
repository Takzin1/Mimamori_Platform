import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  createConfirmationSignature,
  verifyConfirmationSignature,
} from "../src/lib/confirmation-link";

async function source(path: string) {
  return readFile(new URL(path, import.meta.url), "utf8");
}

test("signed confirmation links reject tampering and expiry", () => {
  const secret = "test-secret-with-enough-entropy";
  const now = 1_800_000_000_000;
  const { expiresAt, signature } = createConfirmationSignature(
    "senior-U123",
    "family-U456",
    secret,
    now,
    60
  );

  assert.equal(
    verifyConfirmationSignature("senior-U123", "family-U456", expiresAt, signature, secret, now),
    true
  );
  assert.equal(
    verifyConfirmationSignature("senior-U999", "family-U456", expiresAt, signature, secret, now),
    false
  );
  assert.equal(
    verifyConfirmationSignature("senior-U123", "family-U456", expiresAt, signature, secret, now + 61_000),
    false
  );
});

test("legacy identity-sensitive APIs require verified LIFF subjects", async () => {
  for (const path of [
    "../src/pages/api/me.ts",
    "../src/pages/api/settings.ts",
    "../src/pages/api/pair.ts",
    "../src/pages/api/invite-qr.ts",
    "../src/pages/api/welfare.ts",
    "../src/pages/api/consent.ts",
  ]) {
    const file = await source(path);
    assert.ok(file.includes("verifyLineSubject"), `${path} must verify LIFF identity`);
  }

  const auth = await source("../src/lib/line-auth.ts");
  assert.ok(
    auth.includes('if (!expectedChannelId)'),
    "LINE auth must fail closed when the expected channel id is missing"
  );
});

test("legacy clients send the LIFF access token to protected endpoints", async () => {
  for (const path of [
    "../src/pages/index.tsx",
    "../src/components/PairingView.tsx",
    "../src/components/v19/QrInvitePanel.tsx",
    "../src/components/v19/V19Cards.tsx",
  ]) {
    const file = await source(path);
    assert.ok(
      file.includes('Authorization: `Bearer ${accessToken}`'),
      `${path} must send the LIFF access token`
    );
  }
});

test("legacy six-digit invite consumption is compare-and-set before link creation", async () => {
  const pair = await source("../src/pages/api/pair.ts");
  const consume = pair.indexOf('.update({ is_used: true })');
  const guard = pair.indexOf('.eq("is_used", false)', consume);
  const link = pair.indexOf('.from("family_links")', consume);
  assert.ok(consume >= 0 && guard > consume && link > guard);
  assert.ok(pair.includes('.update({ is_used: false })'), "failed link creation must release the invite");
});

test("welfare concurrent loser cannot emit audit/checkin/notification side effects", async () => {
  const welfare = await source("../src/pages/api/welfare.ts");
  const update = welfare.indexOf('.eq("status", "pending")');
  const select = welfare.indexOf('.select("id")', update);
  const loserGuard = welfare.indexOf("if (!updated || updated.length === 0)", select);
  const audit = welfare.indexOf('await audit(seniorUserId, "welfare.respond"', loserGuard);
  assert.ok(update >= 0 && select > update && loserGuard > select && audit > loserGuard);
});

test("family confirmation endpoint requires signed, live family links", async () => {
  const confirm = await source("../src/pages/api/confirm.ts");
  const notify = await source("../src/pages/api/notify.ts");
  assert.ok(confirm.includes("verifyConfirmationSignature"));
  assert.ok(confirm.includes("isFamilyOf(senior, family)"));
  assert.ok(confirm.includes('"Cache-Control", "private, no-store, max-age=0"'));
  assert.ok(notify.includes("createConfirmationSignature"));
  assert.ok(notify.includes("&exp=") && notify.includes("&sig="));
});

test("visibility refresh listener is removed on effect cleanup", async () => {
  const index = await source("../src/pages/index.tsx");
  assert.ok(index.includes('document.addEventListener("visibilitychange", handleVisibilityChange)'));
  assert.ok(index.includes('document.removeEventListener("visibilitychange", handleVisibilityChange)'));
});
