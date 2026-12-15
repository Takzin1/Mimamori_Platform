"""Make the transparent 見守りくん logo from the provided artwork (white background).

    python3 media/demo/brand/cutout.py

Input : media/demo/brand/mimamori-kun-source.png  (logo as provided, opaque white background)
Output: public/brand/mimamori-kun.png             (same pixels, background made transparent, trimmed)

The background is the near-white area connected to the image border. The outline's anti-aliased edge is
un-blended from white so the logo sits cleanly on any colour. Pixels inside the outline are not changed.
Needs Pillow and NumPy only.
"""
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

root = Path(__file__).resolve().parents[3]
src = root / "media/demo/brand/mimamori-kun-source.png"
dst = root / "public/brand/mimamori-kun.png"

rgb = np.asarray(Image.open(src).convert("RGB")).astype(np.float64)
h, w, _ = rgb.shape
near_white = rgb.min(axis=2) >= 226

# background = near-white pixels connected to the border (4-connectivity)
bg = np.zeros((h, w), bool)
queue = deque((y, x) for y in range(h) for x in (0, w - 1))
queue.extend((y, x) for x in range(w) for y in (0, h - 1))
while queue:
    y, x = queue.popleft()
    if bg[y, x] or not near_white[y, x]:
        continue
    bg[y, x] = True
    for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
        if 0 <= ny < h and 0 <= nx < w and not bg[ny, nx]:
            queue.append((ny, nx))

def dilate(mask, r):
    out = mask.copy()
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            shifted = np.zeros_like(mask)
            ys, yd = (slice(max(dy, 0), h + min(dy, 0)), slice(max(-dy, 0), h + min(-dy, 0)))
            xs, xd = (slice(max(dx, 0), w + min(dx, 0)), slice(max(-dx, 0), w + min(-dx, 0)))
            shifted[ys, xs] = mask[yd, xd]
            out |= shifted
    return out

# outline colour: the darkest pixels along the edge of the shape
edge = dilate(bg, 3) & ~bg
edge_px = rgb[edge]
outline = np.median(edge_px[edge_px.sum(axis=1) < 300], axis=0)

alpha = np.where(bg, 0.0, 1.0)
band = dilate(~bg, 2) & dilate(bg, 2)            # anti-aliased transition between outline and background
unblend = ((255 - rgb) / np.maximum(255 - outline, 1)).mean(axis=2).clip(0, 1)
alpha[band] = unblend[band]
colour = rgb.copy()
colour[band] = outline                           # edge pixels: outline colour at partial opacity
colour[bg & ~band] = outline                     # transparent pixels carry the outline colour, so scaling never bleeds white

rgba = np.dstack([colour, alpha * 255]).round().clip(0, 255).astype(np.uint8)
image = Image.fromarray(rgba, "RGBA")
image = image.crop(image.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox())
dst.parent.mkdir(parents=True, exist_ok=True)
image.save(dst, optimize=True)
print(dst.relative_to(root), image.size, "outline", outline.round().tolist())
