# VIDEO QA REPORT — 見守りくん 制度改定対応デモ

Checked on 2026-12-15 against the finished files in `media/demo/out/`. Each item says how it was checked.
Items that were **not** checked are listed as such in [Not verified](#not-verified). Nothing below is reported as passed
without the check named next to it.

Re-run the technical checks with `bash media/demo/qa/check.sh` (reports and contact sheets in `out/qa/`) and the
browser playback with `node media/demo/qa/playback.mjs media/demo/out/MIMAMORI_PITCH_DEMO_*.mp4`.

## 1. Files and specifications (ffprobe)

| File | Duration | Frames | Video | Audio | Size | sha256 (first 16) |
|---|---:|---:|---|---|---:|---|
| `MIMAMORI_PITCH_DEMO_45S.mp4` | 45.000 s | 1350 | H.264 High@4.0, 1920×1080, 30 fps, yuv420p, ~1.99 Mbps | none | 11.2 MB | `4fd409806e65046b` |
| `MIMAMORI_PITCH_DEMO_30S.mp4` | 30.000 s | 900 | H.264 High@4.0, 1920×1080, 30 fps, yuv420p, ~2.12 Mbps | none | 8.0 MB | `a7baa75b3572cea0` |
| `MIMAMORI_PITCH_DEMO_NARRATED.mp4` | 45.000 s | 1350 | H.264 High@4.0, 1920×1080, 30 fps, yuv420p, ~2.02 Mbps | AAC-LC 48 kHz stereo (192 kbps target; 99 kbps measured, mostly silence) | 12.0 MB | `b654e2ecff6792e1` |
| `MIMAMORI_DEMO_THUMBNAIL.png` | — | — | PNG 1920×1080 RGB | — | 279 kB | `bf3cd7860cc3c832` |

- All three: H.264 High@4.0, yuv420p, 1920×1080 (16:9), constant 30 fps, BT.709 primaries/transfer/matrix, limited range.
  Each MP4 has `moov` before `mdat` (fast start).
- Narrated only: AAC-LC, 48 kHz, stereo. The other two cuts have no audio track, as specified ("A: subtitled, no audio").
- Full decode with `ffmpeg -v error -i <file> -f null -`: no decode errors in any of the three files.
- Container metadata: only the title 「MimamoriPlatform 見守りくん — 制度改定対応デモ（説明用・架空の制度改定）」 and the encoder tags. No paths,
  user names or e-mail addresses (`ffprobe` tags and `strings` scan).

## 2. Playback

Each film was played end to end at normal speed in Chromium (`qa/playback.mjs`, served over HTTP with range requests, as a player streams it).

| File | canPlayType (H.264 High + AAC) | Reached end | Wall time | Frames decoded | Dropped | Stalls | Errors |
|---|---|---|---:|---:|---:|---:|---|
| `MIMAMORI_PITCH_DEMO_45S.mp4` | probably | yes | 45.03 s | 1350 | 0 | 0 | none |
| `MIMAMORI_PITCH_DEMO_30S.mp4` | probably | yes | 30.02 s | 900 | 0 | 0 | none |
| `MIMAMORI_PITCH_DEMO_NARRATED.mp4` | probably | yes | 45.11 s | 1350 | 0 | 0 | none |

Playback was muted (browser autoplay rule), so this run decoded the picture. The narrated file's audio track was decoded in full by ffmpeg (no errors) and measured in section 5.

## 3. Picture

Checked by extracting frames from the finished MP4s (one per second for every film, plus exact frames at every
subtitle boundary and at the narration cues) and looking at them.

| Check | Result | How |
|---|---|---|
| Black frames | none | `blackdetect` (≥ 0.1 s, pixel threshold 0.10) on all three films |
| Odd/broken frames | none seen | 1 fps contact sheets of all three films; exact frames at every subtitle start (+0.1 s, +0.5 s) and end (−0.1 s) in both cuts and at narration cue starts and mid-cue; full decode without errors |
| Still stretches | 45 s: 13.7–16.5, 19.8–21.4, 25.0–27.4 s and the end card from 42.8 s; 30 s: none ≥ 1.5 s | `freezedetect` (≥ 1.5 s). These are the intended reading holds (affected paragraph, proposal, evidence clause) and the end card |
| Transitions | the one dissolve (output → audit trail) and the fade to the end card render cleanly | 1 fps frames at 35–36 s and 39–41 s of the 45 s cuts and 23–24 s, 26–27 s of the 30 s cut |
| Cursor | drawn from the recorded mouse path; on film each pointer move lasts 0.59–1.27 s in the 45 s cuts and 0.43–0.83 s in the 30 s cut (no jumps); each click has one ripple on the clicked control | move durations computed from `events.json` through the timeline's time map; cursor and ripples seen in the 1 fps contact sheets and preview stills (not every click is on a sampled frame) |
| Camera framing | key text readable at 1080p: diff (30日→60日), affected documents, paragraph before/after, evidence clauses, verification line 「独立検証 注意事項あり 未変更 2 箇所」, approve button, audit list | contact sheets |
| Real UI | every product pixel is a Chromium paint of the running app (CDP screencast at device scale 2); no UI text was edited or added. Overlays are only in the margins (step labels, badge, subtitles, notes) or as dimming/outline around real regions | by construction (`capture/capture.mjs` records, `edit/compositor.html` only scales/crops the recorded frames and draws in the margins or around regions); UI strings in the frames read and matched to the product's labels |
| Real results | the exported file in the capture is the product's own download: 「点検記録は60日間保存する。」 with the neighbouring sentence unchanged; audit export lists demo.start, analyze, propose, review, apply; the film shows 「5 件の証跡をハッシュ照合しました。」 | `out/capture/downloads/` |
| Verification status | the film shows the UI's own 「注意事項あり」 (not 「照合済み」) and says nothing stronger | frames 29–31 s; subtitles/narration text |

## 4. Text (subtitles, notes, fonts)

| Check | Result | How |
|---|---|---|
| Subtitle wording | identical to `copy/script-final.md` (yomiyasu final, hash `sha256:e57f58d1298f`) | SRT files compared with the final; on-screen text read in the frames |
| Other on-screen wording | identical to `copy/screen-texts-final.md` (yomiyasu final, hash `sha256:da8fa1a3310e`) | frames of step labels, badge, footnote, end card, end note, thumbnail |
| yomiyasu | lint, diff and materials check recorded; `verify --replay` → `executed … replay=ok` for both finals | see `MIMAMORI_DEMO_SCRIPT.md` |
| Font / glyphs | Noto Sans JP for overlays and for the product UI (Japanese glyph forms; the capture records `notoLoaded: true`); no tofu or Chinese glyph forms seen | capture `fontCheck`, frames |
| Overflow | the longest subtitle (「必要な箇所だけ、根拠付きで修正」), the longest narration line (n1), the footnote and the end notes fit on one line each inside the 1776 px band | frames at those cues |
| Legibility | subtitles 50 px bold (44 px with narration); narration 27 px; footnote 18 px. Contrast on ivory: subtitles and narration ≥ 7.5:1, footnote 5.6:1; end note 6.5:1 on deep green. Inactive step labels are muted on purpose (3.2:1) | WCAG contrast computed from the CSS colours |
| Disclosure | 「説明用デモ・架空の制度改定」 on every product frame; the editing note on every product frame; the end card says it is not a real law change | frames |

## 5. Audio (narrated cut)

| Check | Result | How |
|---|---|---|
| Loudness | integrated −15.9 LUFS (target −16), true peak −5.7 dBTP (limit −1.5), LRA 6.9 LU | `ebur128=peak=true` |
| Narration placement | speech starts at 0.700 / 7.700 / 17.700 / 29.700 / 40.400; speech ends at 6.607 / 11.688 / 22.556 / 33.950 / 43.434 (start + synthesised length) s; manifest starts are 0.7 / 7.7 / 17.7 / 29.7 / 40.4 s | `silencedetect` (−40 dB, 0.3 s) on the MP4's audio |
| Dropouts | none: the only silences inside a line are the comma pauses (0.3 s), and each line ends at its synthesised length | `silencedetect` intervals compared with the clip durations |
| Narration captions vs audio | each narration caption starts with its line and ends 0.45 s after the line ends; the end-card line has no caption (the card shows the words) | `MIMAMORI_DEMO_NARRATION.srt`, frames at cue starts and mid-cue |
| Pronunciation | Open JTalk's phoneme sequence checked for every line (見守りくん m i m a m o r i k u N, 箇所 k a sh o, 文書へ b u N sh o e, 承認 sh o o n i N, 反映 h a N e e) | `out/audio/n*.phonemes.txt` |
| Reproducibility | re-running `audio/tts.mjs` produced byte-identical WAVs | sha256 before/after |
| Voice and music rights | HTS Voice "Mei" (CC BY 3.0) credited on the end card; no voice cloning; no music | `copy/voice-license.txt` |

## 6. Timing

- Durations: 45.000 s, 30.000 s, 45.000 s (ffprobe; exact frame counts 1350 / 900 / 1350).
- The product section of the 45 s cut shows 31.9 s of real capture in 39.6 s of film; the 30 s cut shows 29.8 s of capture in 26.8 s.
  Segment by segment, waiting between operations is shortened (up to 2.6× in the 45 s cut) and reading time is held
  (down to 0.36×). The table below is printed by `edit/timing-report.mjs`. Because of this editing, every product frame
  carries the note 「…操作の間の時間を編集で詰めたり延ばしたりしています。処理速度の実測ではありません。」

### Recorded operations (seconds from capture start)

| operation | start | end | clicks |
|---|---:|---:|---|
| start-demo (デモの開始) | 1.98 | 3.22 | デモを開始 @2.98 |
| analyze (差分の検出と影響範囲分析) | 4.61 | 6.33 | 影響を分析 @6.09 |
| hover-heatmap (ヒートマップの確認) | 8.75 | 10.21 |  |
| select-document (影響を受ける業務文書の選択) | 11.08 | 12.16 | 直接影響（点検業務マニュアル 段落2） @11.94 |
| propose (局所修正案の作成) | 14.26 | 15.76 | 修正案を作成 @15.52 |
| citations (根拠条文の表示) | 17.43 | 18.49 | 根拠条項を確認 @18.28 |
| verify (独立検証結果の表示) | 20.60 | 21.71 | 根拠と構造を再検証 @21.49 |
| confirm (確認欄のチェック) | 23.87 | 25.21 | 根拠、適用条件、修正内容を確認しました @24.99 |
| approve (管理者による承認) | 26.05 | 27.31 | 承認する @27.00 |
| apply (承認内容の文書への反映) | 28.47 | 29.86 | 承認内容を文書に反映 @29.61 |
| output (改訂済み文書の出力) | 31.72 | 32.82 | 改訂済み文書を出力 @32.59 |
| audit-tab (監査証跡を開く) | 34.30 | 36.64 | 監査証跡 @36.42 |
| audit (監査証跡の確認) | 37.46 | 38.41 | 証跡を確認 @38.17 |

### timeline-45s.json: film time vs capture time

| film | capture | real s | film s | speed |
|---|---|---:|---:|---:|
| 0.00–1.00 | 1.68–1.68 | 0.00 | 1.00 | hold |
| 1.00–2.50 | 1.98–3.33 | 1.35 | 1.50 | 0.90× |
| 2.50–3.00 | 3.33–4.61 | 1.28 | 0.50 | 2.57× |
| 3.00–4.40 | 4.61–6.44 | 1.83 | 1.40 | 1.30× |
| 4.40–7.60 | 6.44–8.70 | 2.26 | 3.20 | 0.71× |
| 7.60–9.00 | 8.75–10.21 | 1.46 | 1.40 | 1.04× |
| 9.00–11.00 | 10.21–11.08 | 0.87 | 2.00 | 0.43× |
| 11.00–12.00 | 11.08–12.24 | 1.16 | 1.00 | 1.16× |
| 12.00–17.00 | 12.24–14.21 | 1.97 | 5.00 | 0.39× |
| 17.00–18.30 | 14.26–15.82 | 1.57 | 1.30 | 1.21× |
| 18.30–22.60 | 15.82–17.38 | 1.56 | 4.30 | 0.36× |
| 22.60–23.70 | 17.43–18.58 | 1.15 | 1.10 | 1.04× |
| 23.70–28.00 | 18.58–20.55 | 1.97 | 4.30 | 0.46× |
| 28.00–29.00 | 20.60–21.43 | 0.83 | 1.00 | 0.83× |
| 29.00–29.50 | 21.43–21.79 | 0.36 | 0.50 | 0.72× |
| 29.50–30.80 | 21.79–23.82 | 2.03 | 1.30 | 1.56× |
| 30.80–31.80 | 23.87–25.19 | 1.32 | 1.00 | 1.32× |
| 31.80–32.70 | 26.05–27.25 | 1.20 | 0.90 | 1.33× |
| 32.70–33.60 | 28.47–29.86 | 1.39 | 0.90 | 1.55× |
| 33.60–34.40 | 29.86–31.67 | 1.81 | 0.80 | 2.26× |
| 34.40–35.40 | 31.72–32.94 | 1.22 | 1.00 | 1.22× |
| 35.40–36.30 | 35.97–36.72 | 0.75 | 0.90 | 0.83× |
| 36.30–37.40 | 37.46–38.47 | 1.01 | 1.10 | 0.92× |
| 37.40–39.60 | 38.47–40.01 | 1.53 | 2.20 | 0.70× |

Segments cover 39.60 s of film from 31.87 s of capture; ending card from 39.2 s.

### timeline-30s.json: film time vs capture time

| film | capture | real s | film s | speed |
|---|---|---:|---:|---:|
| 0.00–0.50 | 1.68–1.68 | 0.00 | 0.50 | hold |
| 0.50–1.70 | 1.98–3.28 | 1.30 | 1.20 | 1.08× |
| 1.70–1.90 | 3.28–4.61 | 1.33 | 0.20 | 6.66× |
| 1.90–3.00 | 4.61–6.39 | 1.78 | 1.10 | 1.61× |
| 3.00–5.50 | 6.39–8.70 | 2.31 | 2.50 | 0.92× |
| 5.50–6.30 | 8.75–10.21 | 1.46 | 0.80 | 1.82× |
| 6.30–7.60 | 10.21–11.08 | 0.87 | 1.30 | 0.67× |
| 7.60–8.40 | 11.08–12.19 | 1.11 | 0.80 | 1.39× |
| 8.40–11.00 | 12.19–14.21 | 2.02 | 2.60 | 0.78× |
| 11.00–12.00 | 14.26–15.82 | 1.57 | 1.00 | 1.57× |
| 12.00–14.80 | 15.82–17.38 | 1.56 | 2.80 | 0.56× |
| 14.80–15.60 | 17.43–18.58 | 1.15 | 0.80 | 1.43× |
| 15.60–18.80 | 18.58–20.55 | 1.97 | 3.20 | 0.62× |
| 18.80–19.50 | 20.60–21.43 | 0.83 | 0.70 | 1.19× |
| 19.50–19.90 | 21.43–21.79 | 0.36 | 0.40 | 0.90× |
| 19.90–20.60 | 21.79–23.82 | 2.03 | 0.70 | 2.90× |
| 20.60–21.40 | 23.87–25.19 | 1.32 | 0.80 | 1.64× |
| 21.40–22.10 | 26.05–27.25 | 1.20 | 0.70 | 1.72× |
| 22.10–22.80 | 28.47–29.86 | 1.39 | 0.70 | 1.99× |
| 22.80–23.50 | 31.72–32.89 | 1.17 | 0.70 | 1.67× |
| 23.50–24.20 | 35.97–36.72 | 0.75 | 0.70 | 1.07× |
| 24.20–25.00 | 37.46–38.47 | 1.01 | 0.80 | 1.26× |
| 25.00–26.80 | 38.47–39.81 | 1.33 | 1.80 | 0.74× |

Segments cover 26.80 s of film from 29.81 s of capture; ending card from 26.2 s.

## 7. Secrets and personal information

| Check | Result | How |
|---|---|---|
| Secrets in the files to commit and in all outputs (capture events, layout, downloads, SRT, audio manifests, docs) | no leaks found | gitleaks 8.30.1 (the version the repository's CI uses, checksum-verified) `dir` scan of `media/demo` including `out/` and `.cache/` |
| E-mail addresses, tokens, private keys, local user names | none | regex scan of all text files in `media/demo` |
| On-screen personal data | none. The login form on the welcome screen is empty; the only actor shown is `demo-reviewer`; timestamps are the capture time; hashes are of the synthetic documents | frames and stills |
| Browser chrome / URL bar | not in the picture: the capture records the page viewport only (CDP screencast) | by construction, frames |
| Environment values | `.env.local` holds dummy values only (`https://db.test.invalid`, `synthetic-build-only`) and is git-ignored; it is never displayed | `.gitignore`, frames |
| Thumbnail | 1920×1080 PNG with no text metadata chunks | PNG chunk listing |

## 8. Product integrity

- No product source file was changed (`git status`: only `media/` is new). `next-env.d.ts`, rewritten by `next build`, was restored.
- The repository's own browser test still passes against the running demo after recording: `npm run test:regulatory:e2e` → `PASS Chromium: detect → analyze → propose → approve → apply → download → audit; …`.

## Not verified

- **PowerPoint playback.** Not tested: no PowerPoint in this environment. The files use the combination Microsoft
  recommends for PowerPoint (MP4, H.264 video, AAC audio, yuv420p, fast start), and they played in Chromium (section 2),
  but actual insertion and playback in PowerPoint on Windows/macOS has not been done. Check once before presenting.
- **Listening.** Nobody listened to the narration. Pronunciation, timing and loudness were checked by measurement
  (phoneme labels, silence detection, EBU R128), not by ear. Naturalness of the synthetic voice is unjudged.
- **Continuous viewing by a person.** Frames were reviewed as stills (every second plus cue boundaries), and the
  browser played each file end to end, but no person watched the films in motion. Motion smoothness (camera easing,
  cursor movement) was checked numerically, not by eye.
- **Video-understanding model.** Not available in this environment; not used.
- **Projector/large-screen legibility.** Judged from 1080p frames only.
