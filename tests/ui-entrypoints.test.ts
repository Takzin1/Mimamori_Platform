import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("QR招待・福祉カード・雪害報告の導線を同時に維持する", async () => {
  const source = await readFile(
    new URL("../src/pages/index.tsx", import.meta.url),
    "utf8"
  );

  const requiredMarkers = [
    "QrInvitePanel",
    "InviteAcceptCard",
    "ConnectionBanner",
    "SeniorWelfareCard",
    "FamilyWelfareCard",
    "SnowReportView",
    "onOpenSnow",
  ];

  for (const marker of requiredMarkers) {
    assert.ok(source.includes(marker), `${marker} のUI配線が失われています`);
  }
});
