#!/usr/bin/env bash
# Prepare a Linux machine (Ubuntu 24.04 tested) to regenerate the demo films.
# Installs: ffmpeg, Open JTalk, Noto Sans JP (OFL) and the HTS voice "Mei" (CC BY 3.0).
# Idempotent: downloads are skipped when the cached file already matches its checksum.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cache="$here/.cache"
mkdir -p "$cache/fonts" "$cache/voices"

# 1. System packages (needs root or sudo).
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
$SUDO apt-get update -qq
$SUDO apt-get install -y -qq ffmpeg open-jtalk open-jtalk-mecab-naist-jdic hts-voice-nitech-jp-atr503-m001 unzip

fetch() { # url dest sha256
  if [ -f "$2" ] && echo "$3  $2" | sha256sum -c --status; then return; fi
  curl -fsSL "$1" -o "$2.part"
  echo "$3  $2.part" | sha256sum -c --status || { echo "checksum mismatch: $1" >&2; rm -f "$2.part"; exit 1; }
  mv "$2.part" "$2"
}

# 2. Noto Sans JP (SIL Open Font License 1.1) from the google/fonts repository.
fetch "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf" \
  "$cache/fonts/NotoSansJP-VF.ttf" c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f
fetch "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansjp/OFL.txt" \
  "$cache/fonts/OFL.txt" 1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9

# Make Chromium render the product UI in Noto Sans JP (the UI asks for Hiragino Sans / Yu Gothic / Meiryo,
# which Linux does not have; without this, fontconfig may pick a Chinese font with different glyph forms).
mkdir -p "$HOME/.local/share/fonts/noto" "$HOME/.config/fontconfig"
cp "$cache/fonts/NotoSansJP-VF.ttf" "$HOME/.local/share/fonts/noto/"
if [ ! -f "$HOME/.config/fontconfig/fonts.conf" ]; then
  cat > "$HOME/.config/fontconfig/fonts.conf" <<'XML'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <!-- Demo capture: render Japanese UI text with Noto Sans JP (Japanese glyph forms). -->
  <alias binding="strong"><family>sans-serif</family><prefer><family>Noto Sans JP</family></prefer></alias>
  <alias binding="strong"><family>system-ui</family><prefer><family>Noto Sans JP</family></prefer></alias>
  <alias binding="strong"><family>Hiragino Sans</family><prefer><family>Noto Sans JP</family></prefer></alias>
  <alias binding="strong"><family>Yu Gothic</family><prefer><family>Noto Sans JP</family></prefer></alias>
  <alias binding="strong"><family>Meiryo</family><prefer><family>Noto Sans JP</family></prefer></alias>
  <match target="pattern"><test name="lang" compare="contains"><string>ja</string></test>
    <edit name="family" mode="prepend" binding="strong"><string>Noto Sans JP</string></edit></match>
</fontconfig>
XML
else
  echo "note: $HOME/.config/fontconfig/fonts.conf exists; check that it prefers Noto Sans JP (see README)." >&2
fi
fc-cache -f >/dev/null
fc-match "Hiragino Sans:lang=ja"

# 3. HTS voice "Mei" (Nagoya Institute of Technology, CC BY 3.0) from MMDAgent_Example-1.8.
if ! echo "b19e8e5ddef4d9d9559d654f395818e2bb3c0bbdbbca533f96086de21ac5db2b  $cache/voices/mei_normal.htsvoice" | sha256sum -c --status 2>/dev/null; then
  tmp="$(mktemp -d)"
  fetch "https://sourceforge.net/projects/mmdagent/files/MMDAgent_Example/MMDAgent_Example-1.8/MMDAgent_Example-1.8.zip/download" \
    "$tmp/mmd.zip" f702f2109a07dca103c7b9a5123a25c6dda038f0d7fcc899ff0281d07e873a63
  unzip -q -o -j "$tmp/mmd.zip" "MMDAgent_Example-1.8/Voice/mei/mei_normal.htsvoice" "MMDAgent_Example-1.8/Voice/mei/COPYRIGHT.txt" -d "$cache/voices"
  rm -rf "$tmp"
  echo "b19e8e5ddef4d9d9559d654f395818e2bb3c0bbdbbca533f96086de21ac5db2b  $cache/voices/mei_normal.htsvoice" | sha256sum -c
fi

echo "setup done. Next: see media/demo/README.md"
