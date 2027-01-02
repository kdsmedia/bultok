#!/usr/bin/env python3
"""Hitung FRAME_LAYOUT paling presisi untuk tiap bingkai VIP.

Foto profil digambar browser sebagai elips (border-radius 50%) selebar
`--hole-w` dan setinggi `--hole-h`, berpusat di `--hole-x`/`--hole-y` persen
kotak bingkai. Skrip ini mencari elips terkecil yang:

  * menutup SELURUH lubang wajah (tidak ada latar yang tembus), dan
  * tetap di dalam logam (tidak menyembul ke area transparan bingkai).

Hasilnya dicetak sebagai tabel FRAME_LAYOUT siap tempel di public/index.html.

Jalankan: python3 scripts/fit-frames.py
"""

import math
import re
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
FRAMES = ROOT / 'public' / 'frames'
HOLE_ALPHA = 40
TUCK = 1.0      # piksel: foto menyelip sedikit di bawah logam
SAFETY = 1.5    # piksel: jarak aman ke area transparan


def largest_component(mask):
    """Ambil komponen terbesar: itu lubang wajah, sisanya celah tipis desain."""
    height, width = mask.shape
    seen = np.zeros_like(mask)
    best = np.zeros_like(mask)
    best_size = 0
    for start_y, start_x in zip(*np.nonzero(mask)):
        if seen[start_y, start_x]:
            continue
        queue = deque([(start_y, start_x)])
        seen[start_y, start_x] = True
        cells = []
        while queue:
            y, x = queue.popleft()
            cells.append((y, x))
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                ny, nx = y + dy, x + dx
                if 0 <= ny < height and 0 <= nx < width and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    queue.append((ny, nx))
        if len(cells) > best_size:
            best_size = len(cells)
            best = np.zeros_like(mask)
            ys, xs = zip(*cells)
            best[list(ys), list(xs)] = True
    return best


def edge(mask):
    """Piksel mask yang bersentuhan dengan piksel di luar mask."""
    padded = np.pad(mask, 1, constant_values=False)
    inner = padded[:-2, 1:-1] & padded[2:, 1:-1] & padded[1:-1, :-2] & padded[1:-1, 2:]
    return mask & ~inner


def masks(path):
    frame = np.asarray(Image.open(path).convert('RGBA'))
    transparent = frame[..., 3] < HOLE_ALPHA
    height, width = transparent.shape

    outside = np.zeros_like(transparent)
    queue = deque()
    for x in range(width):
        for y in (0, height - 1):
            if transparent[y, x] and not outside[y, x]:
                outside[y, x] = True
                queue.append((y, x))
    for y in range(height):
        for x in (0, width - 1):
            if transparent[y, x] and not outside[y, x]:
                outside[y, x] = True
                queue.append((y, x))
    while queue:
        y, x = queue.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < height and 0 <= nx < width and transparent[ny, nx] and not outside[ny, nx]:
                outside[ny, nx] = True
                queue.append((ny, nx))

    hole = largest_component(transparent & ~outside)
    return hole, outside


def circle_centre(hole):
    """Pusat lingkaran lubang dari baris terlebar (bawah terpotong pita)."""
    widest = None
    for y in np.nonzero(hole.any(axis=1))[0]:
        xs = np.nonzero(hole[y])[0]
        if xs.size < 20:
            continue
        if widest is None or xs.size > widest[3]:
            widest = (y, xs.min(), xs.max(), xs.size)
    if widest is None:
        raise SystemExit('lubang tidak terdeteksi')
    return (widest[1] + widest[2]) / 2.0 + 0.5, widest[0] + 0.5, (widest[2] - widest[1]) / 2.0


def fit(hole, outside, cx, cy):
    hole_y, hole_x = np.nonzero(edge(hole))
    out_y, out_x = np.nonzero(edge(outside))

    best = None
    for offset_y in np.arange(-4.0, 4.5, 1.0):
        for offset_x in np.arange(-4.0, 4.5, 1.0):
            center_x, center_y = cx + offset_x, cy + offset_y
            hole_u = (hole_x + 0.5 - center_x) ** 2
            hole_v = (hole_y + 0.5 - center_y) ** 2
            out_u = (out_x + 0.5 - center_x) ** 2
            out_v = (out_y + 0.5 - center_y) ** 2
            for ratio in np.arange(0.85, 1.16, 0.01):
                inverse = 1.0 / (ratio * ratio)
                need = float(np.max(hole_u + hole_v * inverse))
                limit = float(np.min(out_u + out_v * inverse))
                if limit - need < SAFETY * SAFETY:
                    continue
                rx = math.sqrt(need)
                ry = rx * ratio
                if best is None or rx * ry < best[0]:
                    best = (rx * ry, rx, ry, center_x, center_y)
    if best is None:
        raise SystemExit('tidak ada elips yang aman')
    _, rx, ry, center_x, center_y = best
    return rx + TUCK, ry + TUCK, center_x, center_y


def main():
    source = (ROOT / 'public' / 'index.html').read_text(encoding='utf-8')
    table = re.search(r'const FRAME_LAYOUT = \{(.*?)\n        \};', source, re.S)
    if not table:
        raise SystemExit('FRAME_LAYOUT tidak ditemukan')
    tiers = [int(tier) for tier in re.findall(r'(\d+): \{', table.group(1))]

    print('const FRAME_LAYOUT = {')
    for tier in sorted(tiers):
        hole, outside = masks(FRAMES / ('vip%d.png' % tier))
        height, width = hole.shape
        cx, cy, radius = circle_centre(hole)
        rx, ry, center_x, center_y = fit(hole, outside, cx, cy)
        print(
            '    %d: { w: %.1f, h: %.1f, x: %.2f, y: %.2f },   // lubang r=%.1f px'
            % (tier, 2 * rx / width * 100, 2 * ry / height * 100,
               center_x / width * 100, center_y / height * 100, radius)
        )
    print('};')


if __name__ == '__main__':
    main()
