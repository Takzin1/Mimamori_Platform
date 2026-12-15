// Prints, as Markdown, the recorded start/end of every operation and how each timeline segment
// maps real capture time to film time (speed < 1 = held/slowed, > 1 = shortened).
//
//   node media/demo/edit/timing-report.mjs [--capture dir] timeline-45s.json [timeline-30s.json ...]
import { readFileSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const captureAt = argv.indexOf("--capture");
const captureDir = resolve(captureAt >= 0 ? argv.splice(captureAt, 2)[1] : join(here, "../out/capture"));
const { t0, events } = JSON.parse(readFileSync(join(captureDir, "events.json"), "utf8"));

function eventTime(ref) {
  const [, type, name, offset] = /^([a-z-]+):([A-Za-z-]+)([+-]\d+(?:\.\d+)?)?$/.exec(ref);
  const event = events.find(e => e.type === type && (e.id === name || e.target === name));
  if (!event) throw new Error("event not found " + ref);
  return event.t - t0 + (offset ? Number(offset) : 0);
}
const f = n => n.toFixed(2);

console.log("## Recorded operations (seconds from capture start)\n");
console.log("| operation | start | end | clicks |\n|---|---:|---:|---|");
for (const start of events.filter(e => e.type === "op-start")) {
  const end = events.find(e => e.type === "op-end" && e.id === start.id && e.t >= start.t);
  const clicks = events.filter(e => e.type === "click" && e.t >= start.t && end && e.t <= end.t)
    .map(e => `${e.label ?? e.target} @${f(e.t - t0)}`).join(", ");
  console.log(`| ${start.id} (${start.description ?? ""}) | ${f(start.t - t0)} | ${end ? f(end.t - t0) : "-"} | ${clicks} |`);
}

for (const file of argv) {
  const timeline = JSON.parse(readFileSync(resolve(file), "utf8"));
  let film = 0, real = 0;
  console.log(`\n## ${basename(file)}: film time vs capture time\n`);
  console.log("| film | capture | real s | film s | speed |\n|---|---|---:|---:|---:|");
  for (const s of timeline.segments) {
    const a = eventTime(s.src[0]), b = eventTime(s.src[1]);
    const out = s.out[1] - s.out[0], src = b - a;
    film += out; real += src;
    const speed = src === 0 ? "hold" : (src / out).toFixed(2) + "×";
    console.log(`| ${f(s.out[0])}–${f(s.out[1])} | ${f(a)}–${f(b)} | ${f(src)} | ${f(out)} | ${speed} |`);
  }
  console.log(`\nSegments cover ${f(film)} s of film from ${f(real)} s of capture; ending card from ${timeline.ending.start} s.`);
}
