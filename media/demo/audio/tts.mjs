// Japanese narration with Open JTalk (offline) and the HTS voice "Mei" (Nagoya Institute of Technology, CC BY 3.0).
//
//   node media/demo/audio/tts.mjs --timeline media/demo/edit/timeline-45s.json
//
// Writes media/demo/out/audio/: one WAV per line, the phoneme sequence Open JTalk used (pronunciation QA),
// a mix placed at the timeline's narration start times, loudness-normalized to -16 LUFS / -1.5 dBTP,
// and manifest-<timeline>.json for render.mjs.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const demoRoot = resolve(here, "..");
const argv = process.argv.slice(2);
const timelinePath = resolve(argv[argv.indexOf("--timeline") + 1] ?? join(demoRoot, "edit/timeline-45s.json"));
const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));
const script = JSON.parse(readFileSync(join(here, "narration.json"), "utf8"));
const out = join(demoRoot, "out/audio");
mkdirSync(out, { recursive: true });

const voice = join(demoRoot, ".cache/voices", script.voice + ".htsvoice");
const dictionary = ["/var/lib/mecab/dic/open-jtalk/naist-jdic", "/usr/share/open_jtalk/dic"].find(existsSync);
if (!existsSync(voice)) throw new Error("voice missing: run media/demo/setup.sh");
if (!dictionary) throw new Error("Open JTalk dictionary missing: run media/demo/setup.sh");

const run = (cmd, args, input) => execFileSync(cmd, args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const duration = file => Number(run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).trim());

const clips = [];
for (const entry of timeline.narration) {
  const line = script.lines.find(l => l.id === entry.id);
  if (!line) throw new Error("narration line missing " + entry.id);
  const raw = join(out, `${line.id}.raw.wav`), wav = join(out, `${line.id}.wav`), trace = join(out, `${line.id}.trace.txt`);
  run("open_jtalk", ["-x", dictionary, "-m", voice, "-r", String(script.rate ?? 1.0), "-fm", String(script.halfTone ?? 0),
    "-ow", raw, "-ot", trace], line.tts ?? line.text);
  // trim synthesizer silence, gentle high-pass, 48 kHz stereo
  run("ffmpeg", ["-y", "-v", "error", "-i", raw, "-af",
    "silenceremove=start_periods=1:start_threshold=-50dB:detection=peak,areverse,silenceremove=start_periods=1:start_threshold=-50dB:detection=peak,areverse,highpass=f=70",
    "-ar", "48000", "-ac", "2", wav]);
  const labels = readFileSync(trace, "utf8");
  // only the [Output label] section: [Generated sequence] repeats the same labels
  const phonemes = [...labels.split("[Output label]")[1]?.split(/\n\s*\n\[/)[0].matchAll(/\^[^-\s]+-([^+\s]+)\+/g) ?? []].map(m => m[1]).join(" ");
  writeFileSync(join(out, `${line.id}.phonemes.txt`), phonemes + "\n");
  clips.push({ id: line.id, text: line.text, start: entry.start, duration: +duration(wav).toFixed(3), file: `${line.id}.wav`, phonemes });
}

// overlap / fit checks
clips.forEach((clip, i) => {
  const next = clips[i + 1]?.start ?? timeline.duration;
  if (clip.start + clip.duration > next - 0.3) throw new Error(`${clip.id} (${clip.duration}s) does not fit before ${next}s`);
});

const mix = `narration-${timeline.id}.wav`, premix = join(out, `premix-${timeline.id}.wav`);
const inputs = clips.flatMap(c => ["-i", join(out, c.file)]);
const delays = clips.map((c, i) => `[${i}:a]adelay=${Math.round(c.start * 1000)}|${Math.round(c.start * 1000)}[a${i}]`).join(";");
const filter = `${delays};${clips.map((_, i) => `[a${i}]`).join("")}amix=inputs=${clips.length}:normalize=0,apad=whole_dur=${timeline.duration}[mix]`;
run("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", filter, "-map", "[mix]", "-t", String(timeline.duration), "-ar", "48000", premix]);
// two-pass loudness normalization
const target = { I: -16, TP: -1.5, LRA: 11 };
const measured = spawnSync("ffmpeg", ["-hide_banner", "-i", premix, "-af", `loudnorm=I=${target.I}:TP=${target.TP}:LRA=${target.LRA}:print_format=json`, "-f", "null", "-"], { encoding: "utf8" });
const stats = JSON.parse(/\{[\s\S]*\}/.exec(measured.stderr)[0]);
run("ffmpeg", ["-y", "-v", "error", "-i", premix, "-af",
  `loudnorm=I=${target.I}:TP=${target.TP}:LRA=${target.LRA}:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true`,
  "-ar", "48000", "-t", String(timeline.duration), join(out, mix)]);

const manifest = { timeline: timeline.id, voice: script.voice, rate: script.rate ?? 1.0, target, clips, mix,
  credit: "Open JTalk / HTS Voice \"Mei\" (c) Nagoya Institute of Technology, CC BY 3.0" };
writeFileSync(join(out, `manifest-${timeline.id}.json`), JSON.stringify(manifest, null, 1));
console.log(JSON.stringify(clips.map(c => ({ id: c.id, start: c.start, duration: c.duration, end: +(c.start + c.duration).toFixed(2) }))));
