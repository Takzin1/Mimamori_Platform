// Renders a pitch-demo cut from the real capture.
//
//   node media/demo/edit/render.mjs --timeline media/demo/edit/timeline-45s.json --out media/demo/out/MIMAMORI_PITCH_DEMO_45S.mp4
//   options: --capture <dir>         capture output (default media/demo/out/capture)
//            --narration <manifest>  narration manifest from audio/tts.mjs: adds narration captions and the AAC track
//            --stills 1.5,6,12       write PNG previews at these times instead of encoding a video
//            --thumbnail <png>       write the thumbnail instead of a video
//            --srt <file>            also write the burned-in captions as SRT
//
// The edit decision list (timeline JSON) refers to capture events and UI regions by name, so a fresh
// capture of the same product re-renders without hand-editing coordinates.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const demoRoot = resolve(here, "..");
const require = createRequire(join(here, "../../../package.json"));
const { chromium } = require("playwright-core");

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, i, all) => {
  if (value.startsWith("--")) pairs.push([value.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
  return pairs;
}, []));
const captureDir = resolve(args.capture ?? join(demoRoot, "out/capture"));
const timeline = JSON.parse(readFileSync(resolve(args.timeline ?? join(here, "timeline-45s.json")), "utf8"));
const narrationText = JSON.parse(readFileSync(join(demoRoot, "audio/narration.json"), "utf8"));
const manifest = args.narration ? JSON.parse(readFileSync(resolve(args.narration), "utf8")) : null;
const fontsDir = join(demoRoot, ".cache/fonts");
if (!existsSync(join(fontsDir, "NotoSansJP-VF.ttf"))) throw new Error("Noto Sans JP missing: run media/demo/setup.sh");

const frames = JSON.parse(readFileSync(join(captureDir, "frames.json"), "utf8"));
const { events } = JSON.parse(readFileSync(join(captureDir, "events.json"), "utf8"));
const layout = JSON.parse(readFileSync(join(captureDir, "layout.json"), "utf8"));
const t0 = frames.t0;
const WIN = { w: 1776, h: 822 };
const MIN_CAMERA_WIDTH = 620;

// ---- resolve references ------------------------------------------------------------------------
function eventTime(ref) {
  const match = /^([a-z-]+):([A-Za-z-]+)([+-]\d+(?:\.\d+)?)?$/.exec(ref);
  if (!match) throw new Error("bad event reference " + ref);
  const [, type, name, offset] = match;
  const event = events.find(e => e.type === type && (e.id === name || e.target === name));
  if (!event) throw new Error("event not found " + ref);
  return event.t - t0 + (offset ? Number(offset) : 0);
}
function regionRect(ref, pad = 0) {
  const [names, snap] = ref.split("@");
  const shot = layout[snap];
  if (!shot) throw new Error("layout snapshot not found " + snap);
  const boxes = names.split("|").map(name => { if (!shot[name]) throw new Error(`region ${name} not in ${snap}`); return shot[name]; });
  const x0 = Math.min(...boxes.map(b => b.x)) - pad, y0 = Math.min(...boxes.map(b => b.y)) - pad;
  const x1 = Math.max(...boxes.map(b => b.x + b.w)) + pad, y1 = Math.max(...boxes.map(b => b.y + b.h)) + pad;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, page: shot.page };
}
function cameraRect(ref, pad) {
  const r = regionRect(ref, pad);
  const aspect = WIN.w / WIN.h;
  let w = Math.max(r.w, r.h * aspect, MIN_CAMERA_WIDTH);
  w = Math.min(w, frames.view.width);
  const h = w / aspect;
  const pageH = frames.frames[0].h;
  let x = r.x + r.w / 2 - w / 2, y = r.y + r.h / 2 - h / 2;
  x = Math.max(0, Math.min(frames.view.width - w, x));
  y = Math.max(0, Math.min(pageH - h, y));
  return { x, y, w, h };
}

const segments = timeline.segments.map(s => ({ out: s.out, src: s.src.map(eventTime), dissolve: s.dissolve ?? 0 }));
for (let i = 1; i < segments.length; i++) if (Math.abs(segments[i].out[0] - segments[i - 1].out[1]) > 1e-6) throw new Error("segments must be contiguous at " + i);
for (const s of segments) if (s.src[1] < s.src[0] - 1e-6) throw new Error("segment runs backwards " + JSON.stringify(s));
const camera = timeline.camera.map((key, i) => {
  const rect = cameraRect(key.to, key.pad ?? 30);
  if (i === 0) return { rect };
  if (key.cut) return { cut: true, t0: key.t, rect };
  return { t0: key.t[0], t1: key.t[1], rect };
});
const spotlights = timeline.spotlights.map(s => ({ t0: s.t[0], t1: s.t[1], rect: regionRect(s.target, s.pad ?? 8) }));
const mouse = events.filter(e => ["move-start", "move", "move-end", "click"].includes(e.type) && e.x !== undefined)
  .map(e => ({ t: e.t - t0, x: e.x, y: e.y })).sort((a, b) => a.t - b.t);
const outTimes = ts => segments.filter(s => s.src[1] > s.src[0] && ts >= s.src[0] && ts <= s.src[1])
  .map(s => s.out[0] + (s.out[1] - s.out[0]) * (ts - s.src[0]) / (s.src[1] - s.src[0]));
const clicks = events.filter(e => e.type === "click").map(e => ({ target: e.target, src: e.t - t0, out: outTimes(e.t - t0) }));

const narrated = Boolean(manifest);
const narrationCues = narrated ? timeline.narration.map(n => {
  const line = narrationText.lines.find(l => l.id === n.id);
  const clip = manifest.clips.find(c => c.id === n.id);
  return { id: n.id, start: n.start, end: +(n.start + clip.duration + 0.45).toFixed(3), text: line.caption ?? line.text, showCaption: n.caption !== false };
}) : [];

const data = {
  dsf: frames.dsf,
  frames: frames.frames.map(f => ({ t: f.t - t0, file: f.file, url: "/capture/frames/" + f.file })),
  segments, camera, spotlights, mouse, clicks,
  captions: timeline.captions,
  narrationCues: narrationCues.filter(c => c.showCaption && c.start < timeline.ending.start),
  steps: timeline.steps,
  stepLabels: ["差分を検出", "影響範囲を特定", "根拠付きで修正", "検証・承認", "出力・監査証跡"],
  cursor: { in: timeline.cursorIn ?? 0.5, out: timeline.ending.start + 0.3 },
  ending: timeline.ending,
  footnote: "実際の操作画面を録画し、操作の間の時間を編集で詰めたり延ばしたりしています。処理速度の実測ではありません。",
  endNote: "説明用デモ・架空の制度改定です。実在の法令の改定ではありません。画面は開発中の製品を実際に操作して録画しました。" +
    (narrated ? "<br>ナレーション：Open JTalk・HTS Voice「Mei」© Nagoya Institute of Technology（CC BY 3.0）" : ""),
};

// ---- tiny static server --------------------------------------------------------------------------
const types = { ".html": "text/html; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png", ".ttf": "font/ttf", ".json": "application/json" };
// /brand/ is the product's own logo (public/brand), the same file the app shows in its sidebar
const roots = { "/edit/": here, "/capture/": captureDir, "/fonts/": fontsDir, "/brand/": resolve(demoRoot, "../../public/brand") };
const server = createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const prefix = Object.keys(roots).find(p => url.startsWith(p));
  const path = prefix && resolve(roots[prefix], "." + url.slice(prefix.length - 1));
  if (!path || !path.startsWith(roots[prefix]) || !existsSync(path) || !statSync(path).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "Content-Type": types[extname(path)] ?? "application/octet-stream", "Cache-Control": "max-age=3600" });
  res.end(readFileSync(path));
});
await new Promise(ok => server.listen(0, "127.0.0.1", ok));
const origin = "http://127.0.0.1:" + server.address().port;

function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const root = "/opt/pw-browsers";
  if (!existsSync(root)) return undefined;
  const dir = readdirSync(root).filter(name => /^chromium-\d+$/.test(name)).sort().pop();
  return dir ? join(root, dir, "chrome-linux64/chrome") : undefined;
}
const browser = await chromium.launch({ executablePath: chromiumPath(), args: ["--force-color-profile=srgb", "--font-render-hinting=none"] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const pageErrors = [];
page.on("pageerror", error => pageErrors.push(error.message));
await page.goto(origin + "/edit/compositor.html");
const fontOk = await page.evaluate(d => window.setup(d), data);
if (!fontOk) throw new Error("Noto Sans JP did not load in the compositor");

function srt(cues) {
  const stamp = s => { const ms = Math.round(s * 1000); return [ms / 3600000 | 0, (ms / 60000 | 0) % 60, (ms / 1000 | 0) % 60].map(v => String(v).padStart(2, "0")).join(":") + "," + String(ms % 1000).padStart(3, "0"); };
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join("\n");
}
if (args.srt) {
  const cues = narrated ? narrationCues.map(c => ({ start: c.start, end: c.end, text: c.text })) : timeline.captions;
  writeFileSync(resolve(args.srt), srt(cues));
}

const fps = timeline.fps, total = Math.round(timeline.duration * fps);
try {
  if (args.thumbnail) {
    const thumb = timeline.thumbnail;
    const frame = data.frames.filter(f => f.t <= eventTime(thumb.at)).pop();
    const rect = regionRect(thumb.region, thumb.pad ?? 20);
    await page.evaluate(([title, sub, url, r]) => window.renderThumbnail(title, sub, url, r), [thumb.title, thumb.sub, frame.url, rect]);
    await page.screenshot({ path: resolve(args.thumbnail), type: "png" });
    console.log("thumbnail", args.thumbnail);
  } else if (args.stills) {
    const dir = join(demoRoot, "out/preview", timeline.id + (narrated ? "-narrated" : ""));
    mkdirSync(dir, { recursive: true });
    for (const value of String(args.stills).split(",")) {
      await page.evaluate(t => window.renderFrame(t), Number(value));
      await page.screenshot({ path: join(dir, `t${Number(value).toFixed(2).padStart(6, "0")}.png`) });
    }
    console.log("stills in", dir);
  } else {
    const out = resolve(args.out);
    mkdirSync(dirname(out), { recursive: true });
    const ffArgs = ["-y", "-hide_banner", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "png", "-i", "-"];
    if (manifest) ffArgs.push("-i", resolve(dirname(resolve(args.narration)), manifest.mix));
    ffArgs.push("-map", "0:v");
    if (manifest) ffArgs.push("-map", "1:a", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2");
    ffArgs.push("-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
      "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-profile:v", "high", "-level:v", "4.0", "-g", "60",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      "-r", String(fps), "-t", String(timeline.duration), "-movflags", "+faststart",
      "-metadata", "title=MimamoriPlatform 見守りくん — 制度改定対応デモ（説明用・架空の制度改定）", out);
    const ff = spawn("ffmpeg", ffArgs, { stdio: ["pipe", "inherit", "inherit"] });
    const done = new Promise((ok, fail) => ff.on("close", code => code === 0 ? ok() : fail(new Error("ffmpeg exit " + code))));
    let lastKey = "", buffer = null, unique = 0;
    const started = Date.now();
    for (let i = 0; i < total; i++) {
      const key = await page.evaluate(t => window.renderFrame(t), i / fps);
      if (key !== lastKey) { buffer = await page.screenshot({ type: "png" }); lastKey = key; unique++; }
      if (!ff.stdin.write(buffer)) await new Promise(ok => ff.stdin.once("drain", ok));
      if (i % 150 === 0) process.stdout.write(`frame ${i}/${total} (${unique} unique, ${((Date.now() - started) / 1000).toFixed(0)}s)\n`);
    }
    ff.stdin.end();
    await done;
    console.log(JSON.stringify({ out, frames: total, unique, seconds: (Date.now() - started) / 1000 }));
  }
  if (pageErrors.length) throw new Error("compositor errors: " + pageErrors.join("; "));
} finally {
  await browser.close();
  server.close();
}
