// Plays each finished film in Chromium at real speed and reports what the browser decoded:
// codec support, duration, size, dropped/decoded frames, stalls, errors, and whether playback reached the end.
// This checks real playback, not PowerPoint.
//
//   node media/demo/qa/playback.mjs media/demo/out/MIMAMORI_PITCH_DEMO_45S.mp4 [...]
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { resolve, basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../package.json"));
const { chromium } = require("playwright-core");
const files = process.argv.slice(2).map(f => resolve(f));

function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const root = "/opt/pw-browsers";
  if (!existsSync(root)) return undefined;
  const dir = readdirSync(root).filter(name => /^chromium-\d+$/.test(name)).sort().pop();
  return dir ? join(root, dir, "chrome-linux64/chrome") : undefined;
}

// Static server with Range support (the browser seeks and streams like a normal player).
const server = createServer((req, res) => {
  const file = files.find(f => "/" + basename(f) === decodeURIComponent(req.url));
  if (!file) { res.writeHead(req.url === "/" ? 200 : 404, { "content-type": "text/html" }); return res.end("<!doctype html><body style='margin:0;background:#000'>"); }
  const size = statSync(file).size, range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  if (range) {
    const start = Number(range[1]), end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": size });
    createReadStream(file).pipe(res);
  }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: chromiumPath(), args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.goto(base + "/");
const results = [];
for (const file of files) {
  const result = await page.evaluate(async src => {
    const support = {
      h264High: document.createElement("video").canPlayType('video/mp4; codecs="avc1.640028"'),
      h264HighAac: document.createElement("video").canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"'),
    };
    document.body.innerHTML = "";
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.style.width = "960px"; v.src = src;
    document.body.appendChild(v);
    const log = { stalls: 0, waiting: 0, errors: [] };
    v.addEventListener("stalled", () => log.stalls++);
    v.addEventListener("waiting", () => log.waiting++);
    v.addEventListener("error", () => log.errors.push(v.error?.message || String(v.error?.code)));
    await new Promise((ok, fail) => { v.addEventListener("loadedmetadata", ok, { once: true }); v.addEventListener("error", fail, { once: true }); setTimeout(() => fail(new Error("metadata timeout")), 15000); }).catch(e => log.errors.push(String(e)));
    const meta = { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
    const started = performance.now();
    let reachedEnd = false;
    if (!log.errors.length) {
      await v.play().catch(e => log.errors.push("play: " + e));
      reachedEnd = await new Promise(ok => { v.addEventListener("ended", () => ok(true), { once: true }); setTimeout(() => ok(false), (v.duration + 15) * 1000); });
    }
    const q = v.getVideoPlaybackQuality?.() ?? {};
    return { support, ...meta, reachedEnd, wallSeconds: +((performance.now() - started) / 1000).toFixed(2), currentTime: v.currentTime,
      totalVideoFrames: q.totalVideoFrames, droppedVideoFrames: q.droppedVideoFrames, ...log };
  }, `${base}/${encodeURIComponent(basename(file))}`);
  results.push({ file: basename(file), ...result });
  console.log(JSON.stringify(results.at(-1)));
}
await browser.close();
server.close();
