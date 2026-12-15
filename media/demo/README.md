# MimamoriPlatform pitch demo films

Product demo films of the Regulatory Demo (`/regulatory`), recorded from the real running product and edited
with scripts in this folder. Everything here regenerates the films; the films themselves are not committed.

| Deliverable | What |
|---|---|
| `MIMAMORI_PITCH_DEMO_45S.mp4` | 45 s main cut, burned-in Japanese subtitles, no audio |
| `MIMAMORI_PITCH_DEMO_30S.mp4` | 30 s short cut, burned-in Japanese subtitles, no audio |
| `MIMAMORI_PITCH_DEMO_NARRATED.mp4` | 45 s cut with Japanese narration (Open JTalk, AAC) |
| `MIMAMORI_DEMO_THUMBNAIL.png` | 1920×1080 thumbnail (real product frame) |
| `MIMAMORI_DEMO_SUBTITLES.srt` | the 45 s subtitles (also `_30S.srt`, and `MIMAMORI_DEMO_NARRATION.srt` for the narration); committed copies in [`subtitles/`](subtitles/) |
| [`MIMAMORI_DEMO_SCRIPT.md`](MIMAMORI_DEMO_SCRIPT.md) | subtitles, narration, on-screen texts, yomiyasu record, voice credit |
| [`STORYBOARD.md`](STORYBOARD.md) | scenes, real operations, camera, captions |
| [`VIDEO_QA_REPORT.md`](VIDEO_QA_REPORT.md) | what was checked on the finished files, and what was not |

Video: 1920×1080, 16:9, 30 fps, H.264 High@4.0, yuv420p, BT.709, `+faststart`. Audio (narrated cut only):
AAC-LC 192 kbps, 48 kHz stereo, −16 LUFS. These settings play offline in PowerPoint (Insert → Video → This Device).

## Honesty rules the pipeline keeps

- Every product frame is a real Chromium paint of the running app. The UI is never modified; the editor only adds a
  camera, a dimming spotlight, a cursor drawn from the recorded mouse path, the logo and step labels in the top bar,
  captions and an end card. The logo inside the product shots is the product's own sidebar mark, recorded as is.
- Waiting between operations is shortened and reading time is held, so every frame carries the note
  「実際の操作画面を録画し、操作の間の時間を編集で詰めたり延ばしたりしています。処理速度の実測ではありません。」
- The data is the fictional demo regulation (record retention 30 → 60 days). 「説明用デモ・架空の制度改定」 is
  on screen throughout; the end card says it is not a real law change.

## Regenerate

```bash
# 0. one-time machine setup: ffmpeg, Open JTalk, Noto Sans JP, HTS voice "Mei" (into media/demo/.cache)
bash media/demo/setup.sh

# 1. run the product in demo mode (dummy Supabase values; no external service is called)
cat > .env.local <<'ENV'
NEXT_PUBLIC_SUPABASE_URL=https://db.test.invalid
NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only
SUPABASE_SERVICE_ROLE_KEY=synthetic-build-only
REGULATORY_DEMO=true
ENV
npm ci && npm run build && npx next start -p 3000 &

# 2. record the real operations (Chromium via playwright-core; CHROMIUM_PATH to choose a binary)
node media/demo/capture/capture.mjs            # → media/demo/out/capture/

# 3. narration (only for the narrated cut)
node media/demo/audio/tts.mjs --timeline media/demo/edit/timeline-45s.json   # → media/demo/out/audio/

# 4. render
O=media/demo/out
node media/demo/edit/render.mjs --timeline media/demo/edit/timeline-45s.json --out $O/MIMAMORI_PITCH_DEMO_45S.mp4 --srt $O/MIMAMORI_DEMO_SUBTITLES.srt
node media/demo/edit/render.mjs --timeline media/demo/edit/timeline-30s.json --out $O/MIMAMORI_PITCH_DEMO_30S.mp4 --srt $O/MIMAMORI_DEMO_SUBTITLES_30S.srt
node media/demo/edit/render.mjs --timeline media/demo/edit/timeline-45s.json --narration $O/audio/manifest-45s.json --out $O/MIMAMORI_PITCH_DEMO_NARRATED.mp4 --srt $O/MIMAMORI_DEMO_NARRATION.srt
node media/demo/edit/render.mjs --timeline media/demo/edit/timeline-45s.json --thumbnail $O/MIMAMORI_DEMO_THUMBNAIL.png

# previews while editing: PNG stills at given film times (→ media/demo/out/preview/)
node media/demo/edit/render.mjs --timeline media/demo/edit/timeline-45s.json --stills 3,12,24,33

# operation start/end times and the capture→film time map
node media/demo/edit/timing-report.mjs media/demo/edit/timeline-45s.json media/demo/edit/timeline-30s.json

# 5. QA (see VIDEO_QA_REPORT.md)
bash media/demo/qa/check.sh
node media/demo/qa/playback.mjs media/demo/out/MIMAMORI_PITCH_DEMO_*.mp4
```

A 45 s render takes about 2–3 minutes on a 4-core container. A new capture differs from the last by a few
hundred milliseconds; the timelines refer to capture events and UI regions by name, so they re-render without edits.

## How it works

| Path | Role |
|---|---|
| `capture/capture.mjs` | Opens `/regulatory` in Chromium (window 1600×2600, device scale 2, `ja-JP`, `Asia/Tokyo`), runs the 13 operations with real eased mouse moves and clicks, and records every painted frame (CDP screencast, 3200 px wide), the mouse path, clicks, operation start/end, UI region rectangles, the files the product exported, and stills. |
| `edit/timeline-*.json` | Edit decision list: segments that map film time to capture time, camera moves to named UI regions, spotlights, step changes, captions, narration starts, the end card, the thumbnail. |
| `edit/compositor.html` | Canvas compositor rendered in Chromium: picks the capture frame for a time, applies the camera, spotlight, cursor and overlays. Fonts: Noto Sans JP. |
| `edit/render.mjs` | Resolves the timeline, drives the compositor frame by frame, pipes PNGs to ffmpeg (libx264 `-preset slow -crf 16`, High@4.0, yuv420p, BT.709, `+faststart`), muxes AAC narration, writes SRT. |
| `edit/timing-report.mjs` | Prints the recorded operation times and the speed of every segment. |
| `audio/narration.json`, `audio/tts.mjs` | The narration lines (from `copy/script-final.md`) and offline synthesis with Open JTalk + HTS voice "Mei", phoneme dump for pronunciation QA, two-pass loudness normalisation, placement check. |
| `brand/` | The 見守りくん logo as provided (`mimamori-kun-source.png`) and `cutout.py`, which makes the transparent `public/brand/mimamori-kun.png` used by both the product (sidebar mark) and the films (top bar, end card, thumbnail). |
| `copy/` | yomiyasu inputs and finals: `script-source.md` (brief), `script-final.md`, `screen-texts-final.md`, `facts.md` (what the demo really does), voice licence. |
| `qa/check.sh`, `qa/playback.mjs` | Technical QA of the finished films (ffprobe, decode, black/freeze, loudness, speech timing, contact sheets) and end-to-end playback in Chromium. |
| `setup.sh` | Machine setup with checksummed downloads. |

`out/` (frames, audio, films) and `.cache/` (font and voice files) are git-ignored.

## Distribute the films

Do not commit the MP4s. After the secrets check in `VIDEO_QA_REPORT.md`, attach them to a GitHub release, for example:

```bash
gh release upload <tag> media/demo/out/MIMAMORI_PITCH_DEMO_45S.mp4 media/demo/out/MIMAMORI_PITCH_DEMO_30S.mp4 \
  media/demo/out/MIMAMORI_PITCH_DEMO_NARRATED.mp4 media/demo/out/MIMAMORI_DEMO_THUMBNAIL.png \
  media/demo/out/MIMAMORI_DEMO_SUBTITLES.srt --repo Takzin1/Mimamori_Platform
```

## Licences of third-party assets

- 見守りくん logo — the project's own artwork, supplied by the project owner (`brand/mimamori-kun-source.png`).
- Noto Sans JP — SIL Open Font License 1.1 (google/fonts).
- HTS Voice "Mei" — © Nagoya Institute of Technology, CC BY 3.0. The narrated cut credits it on the end card; see `copy/voice-license.txt`.
- Open JTalk — Modified BSD licence (Ubuntu package `open-jtalk`).
- No music is used.
