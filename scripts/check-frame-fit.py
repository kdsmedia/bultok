#!/usr/bin/env python3
"""Periksa kecocokan foto (elips CSS) dengan lubang bingkai VIP.

Mensimulasikan apa yang dilakukan browser: foto digambar sebagai elips
seukuran `--hole-w` x `--hole-h` yang berpusat di `--hole-x`/`--hole-y`
persen kotak bingkai, lalu bingkai PNG ditumpuk di atasnya. Skrip ini
melaporkan:

    gap     piksel lubang yang tidak tertutup foto -> latar terlihat (lubang)
    tebal   seberapa dalam foto menyelip di bawah logam (piksel)

Jalankan: python3 scripts/check-frame-fit.py [--json]
"""

import json
import re
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
FRAMES = ROOT / 'public' / 'frames'
INDEX = ROOT / 'public' / 'index.html'

HOLE_ALPHA = 40    # di bawah ini = lubang tembus (latar terlihat)
METAL_ALPHA = 200  # di atas ini = logam pekat


def read_layout():
    source = INDEX.read_text(encoding='utf-8')
    table = re.search(r'const FRAME_LAYOUT = \{(.*?)\n        \};', source, re.S)
    if not table:
        raise SystemExit('FRAME_LAYOUT tidak ditemukan di public/index.html')
    layout = {}
    for tier, body in re.findall(r'(\d+): \{([^}]*)\}', table.group(1)):
        values = dict(re.findall(r'(\w+):\s*([\d.]+)', body))
        layout[int(tier)] = {key: float(value) for key, value in values.items()}
    return layout


def inner_hole(transparent):
    """Lubang wajah = area transparan yang tertutup logam, bukan latar luar."""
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
    return transparent & ~outside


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


def check(tier, layout):
    image = np.asarray(Image.open(FRAMES / ('vip%d.png' % tier)).convert('RGBA'))
    height, width = image.shape[:2]
    alpha = image[..., 3].astype(np.float32) / 255.0

    spot = layout[tier]
    cx = width * spot.get('x', 50.0) / 100.0
    cy = height * spot.get('y', 50.0) / 100.0
    rx = width * spot['w'] / 200.0
    ry = height * spot['h'] / 200.0

    grid_y, grid_x = np.mgrid[0:height, 0:width]
    radial = np.hypot((grid_x + 0.5 - cx) / rx, (grid_y + 0.5 - cy) / ry)

    hole = largest_component(inner_hole(alpha * 255 < HOLE_ALPHA))
    covered = radial <= 1.0
    gap = hole & ~covered
    poke = covered & ~hole & (alpha * 255 < HOLE_ALPHA)
    buried = covered & (alpha * 255 >= METAL_ALPHA)

    gap_y, gap_x = np.nonzero(gap)
    box = None
    if gap_x.size:
        box = (int(gap_x.min()), int(gap_x.max()), int(gap_y.min()), int(gap_y.max()))

    poke_y, poke_x = np.nonzero(poke)
    return {
        'tier': tier,
        'gap': int(gap_x.size),
        'poke': int(poke_x.size),
        'gap_box': box,
        'buried': int(buried.sum()),
        'hole': int(hole.sum()),
        'cx': round(cx / width * 100, 2),
        'cy': round(cy / height * 100, 2),
        'w': spot['w'],
        'h': spot['h'],
    }


def main():
    layout = read_layout()
    results = [check(tier, layout) for tier in sorted(layout)]
    if '--json' in sys.argv:
        print(json.dumps(results, indent=2))
        return
    for row in results:
        state = 'OK' if row['gap'] == 0 and row['poke'] == 0 else 'SALAH'
        print(
            'vip%d: %-6s gap=%d px | menyembul=%d px | menyelip %d px di bawah logam | lubang=%d px'
            % (row['tier'], state, row['gap'], row['poke'], row['buried'], row['hole'])
        )
    total = sum(row['gap'] for row in results)
    poke = sum(row['poke'] for row in results)
    print('total gap: %d px, total menyembul: %d px' % (total, poke))
    if total or poke:
        sys.exit(1)


if __name__ == '__main__':
    main()
