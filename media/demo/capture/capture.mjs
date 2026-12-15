// Real product capture for the MimamoriPlatform pitch demo.
//
// Operates the running Regulatory Demo (/regulatory) in Chromium with real mouse input and records:
//   frames/NNNNN.jpg   every frame the compositor paints (CDP screencast, device scale factor 2)
//   frames.json        paint timestamp of every frame
//   events.json        mouse path, clicks and the start/end of every operation (same clock as the frames)
//   layout.json        page rectangles of the UI regions the editor frames, per operation
//   downloads/         the files the product actually exported (revised document, audit JSON)
//   stills/            full-resolution screenshots of key states (thumbnail and QA)
//
// The UI is never modified. The cursor is not part of the page: the editor draws it from events.json.
//
// Usage: node media/demo/capture/capture.mjs [outDir]
// Env:   DEMO_URL (default http://127.0.0.1:3000), CHROMIUM_PATH (default: Playwright's bundled Chromium)
import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../package.json"));
const { chromium } = require("playwright-core");

const base = process.env.DEMO_URL ?? "http://127.0.0.1:3000";
const out = resolve(process.argv[2] ?? join(here, "../out/capture"));
const VIEW = { width: 1600, height: 2600 };   // tall window: the whole dashboard is rendered without scrolling
const DSF = 2;

function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const root = "/opt/pw-browsers";
  if (existsSync(root)) {
    const dir = readdirSync(root).filter(name => /^chromium-\d+$/.test(name)).sort().pop();
    if (dir && existsSync(join(root, dir, "chrome-linux64/chrome"))) return join(root, dir, "chrome-linux64/chrome");
  }
  return undefined; // fall back to playwright-core's default lookup
}

rmSync(out, { recursive: true, force: true });
for (const sub of ["frames", "downloads", "stills"]) mkdirSync(join(out, sub), { recursive: true });

const browser = await chromium.launch({
  executablePath: chromiumPath(),
  // Real device pixels (not emulation) so the screencast is delivered at 2x; Japanese browser locale.
  args: ["--lang=ja-JP", `--force-device-scale-factor=${DSF}`, `--window-size=${VIEW.width},${VIEW.height}`,
    "--hide-scrollbars", "--disable-smooth-scrolling"],
  env: { ...process.env, LANG: "ja_JP.UTF-8", TZ: "Asia/Tokyo" },
});
const context = await browser.newContext({ viewport: null, locale: "ja-JP", timezoneId: "Asia/Tokyo", acceptDownloads: true });
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", error => pageErrors.push(error.message));

const now = () => Date.now() / 1000;
const events = [];
const frames = [];
const layout = {};
let mouse = { x: 1100, y: 420 };
const log = (type, data = {}) => { const event = { t: now(), type, ...data }; events.push(event); return event; };
const sleep = ms => page.waitForTimeout(ms);

await page.goto(base + "/regulatory", { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
const fontCheck = await page.evaluate(async () => {
  const families = getComputedStyle(document.querySelector("h1")).fontFamily;
  return { families, notoLoaded: document.fonts.check("16px 'Noto Sans JP'"), innerWidth, innerHeight, dpr: devicePixelRatio };
});

const cdp = await context.newCDPSession(page);
let frameIndex = 0;
cdp.on("Page.screencastFrame", async frame => {
  const file = String(frameIndex++).padStart(5, "0") + ".jpg";
  writeFileSync(join(out, "frames", file), Buffer.from(frame.data, "base64"));
  frames.push({ file, t: frame.metadata.timestamp, w: frame.metadata.deviceWidth, h: frame.metadata.deviceHeight,
    scrollY: frame.metadata.scrollOffsetY });
  await cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: VIEW.width * DSF, maxHeight: VIEW.height * DSF });

// ---- named UI regions (page coordinates in CSS px) ---------------------------------------------
const section = heading => page.locator("section").filter({ has: page.getByRole("heading", { name: heading, exact: false }) }).first();
const regions = {
  sidebar: () => page.locator("aside").first(),
  brand: () => page.locator("aside a").first(),
  nav: () => page.locator("aside nav").first(),
  header: () => page.locator("main > div").first(),
  welcome: () => page.locator("[class*='welcome']").first(),
  startButton: () => page.getByRole("button", { name: "デモを開始" }),
  badge: () => page.getByText("架空データで実行中"),
  status: () => page.getByRole("status").first(),
  metrics: () => page.locator("[class*='metrics']").first(),
  versions: () => section("比較する版"),
  analyzeButton: () => page.getByRole("button", { name: /影響を分析|再分析/ }),
  heatmap: () => section("文書別の影響箇所"),
  diff: () => section("改定前後の比較"),
  diffSplit: () => section("改定前後の比較").locator("[class*='split']").first(),
  diffEvidence: () => section("改定前後の比較").locator("[class*='evidence']").first(),
  directImpact: () => page.getByRole("button", { name: /直接影響/ }).first(),
  segment: () => section("点検業務マニュアル · 段落"),
  segmentSplit: () => section("点検業務マニュアル · 段落").locator("[class*='split'], [class*='quote']").first(),
  segmentEvidence: () => section("点検業務マニュアル · 段落").locator("[class*='evidence']").first(),
  proposeButton: () => page.getByRole("button", { name: "修正案を作成" }),
  review: () => section("確認・承認"),
  citations: () => section("確認・承認").locator("details").first(),
  citationSummary: () => page.getByText("根拠条項を確認"),
  reviewHead: () => section("確認・承認").locator("[class*='reviewHead']").first(),
  proposalQueue: () => section("確認・承認").locator("select").first(),
  verification: () => section("確認・承認").locator("[class*='evidence']").first(),
  verificationStatus: () => section("確認・承認").locator("[class*='evidence'] strong").first(),
  retained: () => page.getByText(/未変更 \d+ 箇所/).first(),
  verifyButton: () => page.getByRole("button", { name: "根拠と構造を再検証" }),
  confirm: () => page.getByRole("checkbox", { name: "根拠、適用条件、修正内容を確認しました" }),
  approveButton: () => page.getByRole("button", { name: "承認する" }),
  applyButton: () => page.getByRole("button", { name: "承認内容を文書に反映" }),
  outputButton: () => page.getByRole("button", { name: "改訂済み文書を出力" }),
  auditNav: () => page.locator("aside").getByRole("button", { name: "監査証跡" }),
  auditPanel: () => section("証跡の確認"),
  auditButton: () => page.getByRole("button", { name: "証跡を確認" }),
  auditList: () => section("証跡の確認").locator("ul").first(),
  auditMessage: () => section("証跡の確認").getByText(/件の証跡をハッシュ照合しました/),
  roleInfo: () => page.locator("aside [class*='sideBottom']").first(),
};

async function rect(name) {
  const locator = regions[name]();
  if (!(await locator.count())) return null;
  const box = await locator.first().boundingBox();
  if (!box) return null;
  const scrollY = await page.evaluate(() => scrollY);
  return { x: +box.x.toFixed(1), y: +(box.y + scrollY).toFixed(1), w: +box.width.toFixed(1), h: +box.height.toFixed(1) };
}
async function snapshot(label) {
  const result = {};
  for (const name of Object.keys(regions)) { const box = await rect(name); if (box) result[name] = box; }
  result.page = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
  layout[label] = result;
  log("layout", { label });
}

// ---- human-like mouse ---------------------------------------------------------------------------
const ease = x => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
async function moveTo(name, { dx = 0, dy = 0, anchor = "center" } = {}) {
  const box = await rect(name);
  if (!box) throw new Error("region not found: " + name);
  const tx = anchor === "left" ? box.x + Math.min(28, box.w / 2) + dx : box.x + box.w / 2 + dx;
  const ty = box.y + box.h / 2 + dy;
  const from = { ...mouse };
  const distance = Math.hypot(tx - from.x, ty - from.y);
  const duration = Math.min(950, Math.max(420, 260 + distance * 0.55));
  const steps = Math.max(12, Math.round(duration / 16));
  // gentle arc: offset perpendicular to the path, proportional to distance
  const nx = -(ty - from.y) / (distance || 1), ny = (tx - from.x) / (distance || 1);
  const bend = Math.min(60, distance * 0.08);
  log("move-start", { target: name, x: from.x, y: from.y });
  for (let i = 1; i <= steps; i++) {
    const k = ease(i / steps);
    const arc = Math.sin(Math.PI * k) * bend;
    const x = from.x + (tx - from.x) * k + nx * arc, y = from.y + (ty - from.y) * k + ny * arc;
    await page.mouse.move(x, y);
    log("move", { x: +x.toFixed(1), y: +y.toFixed(1) });
    await sleep(duration / steps);
  }
  mouse = { x: tx, y: ty };
  log("move-end", { target: name, x: tx, y: ty });
}
async function click(name, label, options) {
  await moveTo(name, options);
  await sleep(140);
  log("click", { target: name, label, x: mouse.x, y: mouse.y });
  await page.mouse.down();
  await sleep(80);
  await page.mouse.up();
}

// Each operation: mark start, act, wait for the real UI result, mark end, record layout, rest.
async function operation(id, description, act, rest = 900) {
  log("op-start", { id, description });
  await act();
  await sleep(120);
  log("op-end", { id, description });
  await snapshot(id);
  await sleep(rest);
}

const saveDownload = async (promise, name) => {
  const download = await promise;
  const path = join(out, "downloads", name);
  await download.saveAs(path);
  log("download", { name, suggested: download.suggestedFilename() });
  return path;
};
const still = async name => page.screenshot({ path: join(out, "stills", name + ".png"), fullPage: false });

// ---- the demo -------------------------------------------------------------------------------------
await page.mouse.move(mouse.x, mouse.y);
await sleep(1200);
await snapshot("welcome");
await still("01-welcome");
log("mark", { id: "capture-ready" });

await operation("start-demo", "デモの開始", async () => {
  await click("startButton", "デモを開始");
  await page.getByText("架空データで実行中").waitFor();
});
await still("02-started");

await operation("analyze", "差分の検出と影響範囲分析", async () => {
  await click("analyzeButton", "影響を分析");
  await page.getByText("影響範囲を分析しました。").waitFor();
}, 1600);
await still("03-analyzed");

await operation("hover-heatmap", "ヒートマップの確認", async () => {
  await moveTo("heatmap", { dy: 40 });
}, 700);

await operation("select-document", "影響を受ける業務文書の選択", async () => {
  await click("directImpact", "直接影響（点検業務マニュアル 段落2）", { anchor: "left", dx: 40 });
  await regions.proposeButton().waitFor();
}, 1400);
await still("04-segment");

await operation("propose", "局所修正案の作成", async () => {
  await click("proposeButton", "修正案を作成");
  await page.getByText("根拠付きの修正案を作成しました。").waitFor();
}, 1400);

await operation("citations", "根拠条文の表示", async () => {
  await click("citationSummary", "根拠条項を確認", { anchor: "left", dx: 30 });
  await page.getByText("本則/第3条").first().waitFor();
}, 1400);
await still("05-citations");

await operation("verify", "独立検証結果の表示", async () => {
  await click("verifyButton", "根拠と構造を再検証");
  await page.getByText("未変更 2 箇所").waitFor();
}, 1400);
await still("06-verified");

await operation("confirm", "確認欄のチェック", async () => {
  await click("confirm", "根拠、適用条件、修正内容を確認しました");
  await page.waitForFunction(() => [...document.querySelectorAll("input[type=checkbox]")].some(box => box.checked));
}, 600);

await operation("approve", "管理者による承認", async () => {
  await click("approveButton", "承認する");
  await regions.applyButton().waitFor();
}, 900);

await operation("apply", "承認内容の文書への反映", async () => {
  await click("applyButton", "承認内容を文書に反映");
  await page.getByText("改訂版を作成し、未変更箇所を照合しました。").waitFor();
}, 1200);
await still("07-applied");

await operation("output", "改訂済み文書の出力", async () => {
  const pending = page.waitForEvent("download");
  await click("outputButton", "改訂済み文書を出力");
  await saveDownload(pending, "revised-document.md");
  await page.getByText("ファイルを出力しました。").waitFor();
}, 1200);

await operation("audit-tab", "監査証跡を開く", async () => {
  await click("auditNav", "監査証跡", { anchor: "left", dx: 30 });
  await regions.auditButton().waitFor();
}, 700);

await operation("audit", "監査証跡の確認", async () => {
  await click("auditButton", "証跡を確認");
  await page.getByText(/件の証跡をハッシュ照合しました/).waitFor();
}, 1800);
await still("08-audit");

// Evidence of the audit export (not shown in the film; checked by QA).
const auditDownload = page.waitForEvent("download");
await page.getByRole("button", { name: "JSONを出力" }).click();
await saveDownload(auditDownload, "audit.json");
await sleep(400);
log("mark", { id: "capture-end" });

await cdp.send("Page.stopScreencast");
await sleep(300);
await browser.close();

const t0 = frames[0]?.t ?? events[0].t;
writeFileSync(join(out, "frames.json"), JSON.stringify({ t0, dsf: DSF, view: VIEW, frames }, null, 1));
writeFileSync(join(out, "events.json"), JSON.stringify({ t0, events }, null, 1));
writeFileSync(join(out, "layout.json"), JSON.stringify(layout, null, 1));
const meta = {
  capturedAt: new Date().toISOString(), base, view: VIEW, dsf: DSF, frames: frames.length,
  durationSec: +(events.at(-1).t - t0).toFixed(2), fontCheck, pageErrors,
  operations: events.filter(e => e.type === "op-start" || e.type === "op-end").map(e => ({ type: e.type, id: e.id, t: +(e.t - t0).toFixed(3) })),
};
writeFileSync(join(out, "capture-meta.json"), JSON.stringify(meta, null, 1));
console.log(JSON.stringify({ out, frames: frames.length, duration: meta.durationSec, fontCheck, pageErrors }, null, 1));
if (pageErrors.length) process.exitCode = 1;
