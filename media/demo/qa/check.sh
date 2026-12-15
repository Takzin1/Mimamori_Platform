#!/usr/bin/env bash
# Technical QA of the finished films. Writes reports and contact sheets to media/demo/out/qa/.
#   bash media/demo/qa/check.sh
set -euo pipefail
demo="$(cd "$(dirname "$0")/.." && pwd)"
out="$demo/out"; qa="$out/qa"; mkdir -p "$qa"
font="$demo/.cache/fonts/NotoSansJP-VF.ttf"

for f in "$out"/MIMAMORI_PITCH_DEMO_*.mp4; do
  name="$(basename "$f" .mp4)"
  {
    echo "# $name"
    echo "## streams"
    ffprobe -v error -show_entries stream=index,codec_name,profile,level,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_frames,color_space,color_transfer,color_primaries,color_range,sample_rate,channels,channel_layout,bit_rate \
      -show_entries format=duration,size,bit_rate -of compact "$f"
    echo "## metadata tags"
    ffprobe -v error -show_entries format_tags:stream_tags -of compact "$f"
    echo "## top-level atoms (moov before mdat = faststart)"
    python3 - "$f" <<'PY'
import os, struct, sys
f = sys.argv[1]; end = os.path.getsize(f); atoms = []; pos = 0
with open(f, "rb") as fh:
    while pos + 8 <= end and len(atoms) < 50:
        fh.seek(pos); size, typ = struct.unpack(">I4s", fh.read(8))
        if size == 1: size = struct.unpack(">Q", fh.read(8))[0]
        if size == 0: size = end - pos
        if size < 8: atoms.append("?"); break
        atoms.append(typ.decode("latin1")); pos += size
print(" ".join(atoms))
PY
    echo "## full decode errors (empty = none)"
    ffmpeg -v error -i "$f" -f null - 2>&1 || true
    echo "## black frames (blackdetect d>=0.1s, empty = none)"
    ffmpeg -nostats -i "$f" -an -vf "blackdetect=d=0.1:pix_th=0.10" -f null - 2>&1 | grep -o "black_start.*" || true
    echo "## still stretches >= 1.5 s (freezedetect)"
    ffmpeg -nostats -i "$f" -an -vf "freezedetect=n=0.001:d=1.5" -f null - 2>&1 | grep -oE "freeze_(start|duration|end): [0-9.]+" | paste - - - || true
    if ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$f" | grep -q .; then
      echo "## loudness (EBU R128)"
      ffmpeg -nostats -i "$f" -vn -af ebur128=peak=true -f null - 2>&1 | sed -n '/Summary/,$p' | grep -E "I:|LRA:|Peak:"
      echo "## speech intervals (silence < -40 dB for >= 0.3 s)"
      ffmpeg -nostats -i "$f" -vn -af silencedetect=n=-40dB:d=0.3 -f null - 2>&1 | grep -oE "silence_(start|end): [0-9.]+" | paste - - || true
    fi
  } > "$qa/$name.txt"
  # contact sheet: one frame per second, labelled with the frame's time
  ffmpeg -v error -y -i "$f" -vf "select='not(mod(n\,30))',scale=640:-1,drawtext=fontfile=$font:text='%{eif\:n\:d}s':x=10:y=8:fontsize=24:fontcolor=white:box=1:boxcolor=0x0f3b33,tile=3x8:padding=4:color=white" \
    -fps_mode vfr "$qa/$name-sheet-%d.png"
  echo "wrote $qa/$name.txt"
done
