import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const base = process.env.REGULATORY_TEST_URL ?? "http://127.0.0.1:3000";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
  headless: true,
});
try {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 940 } });
  const page = await context.newPage();
  const frontendErrors = [];
  page.on("pageerror", error => frontendErrors.push(error.message));
  const write = (token, body) => context.request.post(base + "/api/regulatory", {
    headers: { Authorization: "Bearer " + token, "x-regulatory-demo": "1" }, data: body,
  });
  await page.goto(base + "/regulatory");
  await page.getByRole("button", { name: "デモを開始" }).click();
  await page.getByText("架空データで実行中").waitFor();
  await page.getByRole("button", { name: "適用前に試算" }).click();
  await page.getByRole("heading", { name: "適用前シミュレーション" }).waitFor();
  await page.getByText(/試算 11分/).waitFor();
  await page.getByRole("button", { name: "影響を分析" }).click();
  await page.getByText("影響範囲を分析しました。").waitFor();
  await page.getByRole("button", { name: /間接影響/ }).waitFor();
  await page.getByRole("button", { name: /直接影響/ }).click();
  await page.getByRole("button", { name: "修正案を作成" }).click();
  await page.getByText("根拠付きの修正案を作成しました。").waitFor();
  await page.getByRole("button", { name: "根拠と構造を再検証" }).click();
  await page.getByText("未変更 2 箇所").waitFor();
  assert.equal(await page.getByRole("button", { name: "承認する" }).isDisabled(), true);
  await page.getByRole("checkbox", { name: "根拠、適用条件、修正内容を確認しました" }).check();
  await page.getByRole("button", { name: "承認する" }).click();
  await page.getByRole("button", { name: "承認内容を文書に反映" }).click();
  await page.getByText("改訂版を作成し、未変更箇所を照合しました。").waitFor();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "改訂済み文書を出力" }).click();
  const file = await download;
  const physical = await file.path();
  assert.equal(await readFile(physical, "utf8"),
    "# 日常点検\n\n架空市点検要領第3条に従う。点検記録は60日間保存する。\n連絡先は所定の台帳を参照する。");

  await page.getByRole("button", { name: "監査証跡" }).click();
  await page.getByRole("button", { name: "証跡を確認" }).click();
  await page.getByText("5 件の証跡をハッシュ照合しました。").waitFor();
  const auditDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "JSONを出力" }).click();
  const audit = JSON.parse(await readFile(await (await auditDownload).path(), "utf8"));
  assert.deepEqual(audit.events.map(event => event.action), ["demo.start", "analyze", "propose", "review", "apply"]);
  assert.equal(audit.events[4].detail.unchangedSegments, 2);

  const secondSession = await context.request.post(base + "/api/regulatory", { data: { action: "demo_start" } });
  const token = (await secondSession.json()).token;
  assert.equal((await write(token, { action: "output", proposalId: audit.events[2].detail.proposalId })).status(), 404);
  assert.equal((await write(token, { action: "upload", input: {
    document_id: "secret", title: "demo should reject real uploads", format: "txt",
    jurisdiction: "any", service: "any", content: "YQ==",
  } })).status(), 403);
  const noAuth = await context.request.post(base + "/api/regulatory", { data: { action: "view" } });
  assert.equal(noAuth.status(), 401);
  assert.match(noAuth.headers()["cache-control"], /no-store/);

  await page.getByRole("button", { name: "影響分析" }).click();
  await page.getByRole("button", { name: "義務と文書の整合性を試算" }).click();
  await page.getByRole("heading", { name: "改定前後の義務と文書の整合性" }).waitFor();
  await page.getByRole("button", { name: "義務・根拠で比較（試験）" }).click();
  await page.getByRole("heading", { name: "義務の変更と根拠" }).waitFor();
  const evidencePage = await context.newPage();
  await evidencePage.goto(base + "/regulatory-errors");
  await evidencePage.getByRole("heading", { name: "検索評価と失敗例" }).waitFor();
  await evidencePage.close();

  await page.getByRole("button", { name: "制度の時間軸" }).click();
  await page.getByRole("button", { name: "タイムラインを表示" }).click();
  await page.getByRole("heading", { name: "施行・適用予定カレンダー" }).waitFor();
  await page.getByText("施行・適用期間内").waitFor();
  await page.setViewportSize({ width: 375, height: 800 });
  await page.getByRole("button", { name: "影響分析" }).click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (process.env.REGULATORY_SCREENSHOT) await page.screenshot({ path: process.env.REGULATORY_SCREENSHOT, fullPage: true });
  const workspace = await context.newPage();
  workspace.on("pageerror", error => frontendErrors.push(error.message));
  await workspace.goto(base + "/regulatory");
  await workspace.getByRole("button", { name: "確認キューのデモ" }).click();
  const queue = workspace.getByRole("region", { name: "制度改定対応ワークスペース" });
  await queue.getByRole("heading", { name: "確認キュー" }).waitFor();
  await queue.getByRole("button", { name: /確認が必要/ }).click();
  await queue.locator("article").filter({ hasText: "職員向けの条項早見表" }).getByRole("button").first().click();
  await queue.getByRole("button", { name: "確認済みにする" }).click();
  await workspace.getByText("確認状況を更新しました。").waitFor();
  assert.equal(await queue.getByRole("button", { name: "修正・承認の操作へ" }).count(), 0);
  await queue.getByRole("button", { name: /修正候補/ }).click();
  await queue.locator("article").filter({ hasText: "点検業務マニュアル" }).getByRole("button").first().click();
  await queue.getByRole("button", { name: "修正・承認の操作へ" }).click();
  await workspace.getByRole("button", { name: "修正案を作成" }).click();
  await queue.locator("ins").filter({ hasText: "6" }).waitFor();
  await workspace.setViewportSize({ width: 375, height: 800 });
  await queue.getByRole("button", { name: "ピンポイント修正案" }).click();
  assert.ok(await queue.locator("ins").isVisible());
  await workspace.getByRole("checkbox", { name: "根拠、適用条件、修正内容を確認しました" }).check();
  await workspace.getByRole("button", { name: "承認する" }).click();
  await workspace.getByRole("button", { name: "承認内容を文書に反映" }).click();
  await workspace.getByText("改訂版を作成し、未変更箇所を照合しました。").waitFor();
  const latestDownload = workspace.waitForEvent("download");
  await workspace.getByRole("button", { name: "改訂済み文書を出力" }).click();
  assert.match(await readFile(await (await latestDownload).path(), "utf8"), /点検記録は60日間保存する。\n連絡先/);
  await workspace.getByRole("button", { name: "監査証跡" }).click();
  await workspace.getByRole("button", { name: "証跡を確認" }).click();
  await workspace.getByText("6 件の証跡をハッシュ照合しました。").waitFor();
  await workspace.close();
  assert.deepEqual(frontendErrors, []);
  console.log("PASS Chromium: detect → analyze → propose → approve → apply → download → audit; dry-run, verified evidence, timeline, session isolation and mobile layout");
} finally {
  await browser.close();
}
