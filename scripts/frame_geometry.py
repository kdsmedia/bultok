"""Geometri bingkai VIP: cari lubang wajah yang bersih dari celah desain.

Dipakai bersama oleh:
    scripts/fit-frames.py        -> menghitung tabel FRAME_LAYOUT
    scripts/make-frame-masks.py  -> membuat mask foto (vipN-mask.png)
    scripts/check-frame-fit.py   -> memeriksa hasilnya

Butuh numpy dan Pillow (`pip install numpy pillow`).
"""

import re
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
FRAMES = ROOT / 'public' / 'frames'
INDEX = ROOT / 'public' / 'index.html'

HOLE_ALPHA = 40     # di bawah ini = transparan
OPEN_RADIUS = 6     # piksel: buang celah tipis (sela pita & dedaunan)


def largest_component(mask):
    """Komponen transparan terbesar: lubang wajah."""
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


def outer_region(transparent):
    """Area transparan yang menyambung ke tepi kanvas (latar luar bingkai)."""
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
    return outside


def load(path):
    frame = np.asarray(Image.open(path).convert('RGBA'))
    return frame, frame[..., 3] < HOLE_ALPHA


def enclosed(transparent):
    """Semua area transparan yang tertutup logam (lubang wajah + celah desain)."""
    outside = outer_region(transparent)
    return outside, transparent & ~outside


def face_opening(transparent):
    """Lubang wajah tanpa celah tipis: buka morfologi lalu ambil komponen terbesar.

    Celah antara cincin dan pita (serta sela dedaunan) lebih tipis dari
    OPEN_RADIUS sehingga hilang, sedangkan lubang wajah tetap utuh.
    """
    outside, hole = enclosed(transparent)
    raw = Image.fromarray((hole * 255).astype(np.uint8))
    kernel = OPEN_RADIUS * 2 + 1
    opened = raw.filter(ImageFilter.MinFilter(kernel)).filter(ImageFilter.MaxFilter(kernel))
    clean = largest_component(np.asarray(opened) > 127)
    return outside, hole, clean


def read_layout():
    source = INDEX.read_text(encoding='utf-8')
    table = re.search(r'const FRAME_LAYOUT = \{(.*?)\n        \};', source, re.S)
    if not table:
        raise SystemExit('FRAME_LAYOUT tidak ditemukan di public/index.html')
    layout = {}
    for tier, body in re.findall(r'(\d+): \{([^}]*)\}', table.group(1)):
        layout[int(tier)] = {k: float(v) for k, v in re.findall(r'(\w+):\s*([\d.]+)', body)}
    return layout


def frame_path(tier):
    return FRAMES / ('vip%d.png' % tier)


ANGLES = 720
OPAQUE = 200          # alpha >= ini dianggap logam padat
MIN_GAP_SAMPLES = 10  # area tembus < 5 px dianggap garis tipis desain


def rays(alpha, cx, cy, max_radius):
    """r1 (ujung tembus pertama) dan r2 (awal tembus lebar berikutnya) tiap sudut."""
    import math

    angles = np.linspace(0, 2 * math.pi, ANGLES, endpoint=False)
    radii = np.arange(0.5, max_radius, 0.5)
    height, width = alpha.shape
    r1 = np.full(ANGLES, np.nan)
    r2 = np.full(ANGLES, np.nan)

    for index, angle in enumerate(angles):
        xs = np.clip(np.round(cx + math.cos(angle) * radii).astype(int), 0, width - 1)
        ys = np.clip(np.round(cy + math.sin(angle) * radii).astype(int), 0, height - 1)
        solid = alpha[ys, xs] >= OPAQUE
        first_solid = int(np.argmax(solid)) if solid.any() else len(radii)
        if first_solid > 0:
            r1[index] = radii[min(first_solid, len(radii) - 1)]

        position = first_solid
        while position < len(radii):
            while position < len(radii) and solid[position]:
                position += 1
            start = position
            while position < len(radii) and not solid[position]:
                position += 1
            if position - start >= MIN_GAP_SAMPLES:
                r2[index] = radii[start]
                break
    return angles, r1, r2


def photo_radius(angles, rx, ry):
    return 1.0 / np.sqrt((np.cos(angles) / rx) ** 2 + (np.sin(angles) / ry) ** 2)
