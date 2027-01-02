"""Potong bingkai VIP 1-5 dari 1798551411048.jpg menjadi PNG transparan.

Jalankan dari root proyek:  python3 scripts/extract-frames.py
Butuh numpy dan Pillow (`pip install numpy pillow`).

Tahapan:
1. Latar gambar diukur dari pinggir foto, lalu tiap piksel dinilai dari
   jaraknya ke warna latar (alpha halus 1-2 piksel, bukan garis keras).
2. Sisa piksel latar dibuang: hanya komponen besar (badan bingkai dan kilau
   desain) yang dipertahankan, bercak kecil dan selaput gelap dibuang.
3. Lubang wajah dibersihkan: elips dalam cincin logam dibuat transparan
   penuh, sehingga foto profil bisa menempel rapi sampai logam.
4. Warna tepi dibersihkan dari warna latar (decontamination) supaya tidak
   ada garis gelap saat bingkai diperbesar.
5. Bingkai dinormalkan ke kanvas 512x512 dengan lubang tepat di tengah, lalu
   tabel FRAME_LAYOUT (w, h) dicetak untuk CSS .big-photo-avatar.
"""

import numpy as np
from PIL import Image
from collections import deque

SRC = '1798551411048.jpg'
OUT = 'public/frames'
CANVAS = 512

# Kotak pencarian tiap bingkai pada gambar sumber (x0, x1, y0, y1)
BANDS = {
    1: (81, 327, 250, 535),
    2: (385, 637, 250, 535),
    3: (690, 947, 250, 535),
    4: (200, 479, 615, 915),
    5: (535, 836, 615, 915),
}

MATTE_LO = 55.0      # jarak ke latar di bawah ini = transparan (bayangan dibuang)
MATTE_HI = 82.0      # jarak ke latar di atas ini = pekat
BODY_DISTANCE = 130.0  # inti bingkai (logam terang): tepi lunak hanya di dekat ini
BODY_CHROMA = 0.35     # permata/logam berwarna ikut jadi inti walau agak gelap
BODY_CHROMA_DISTANCE = 90.0
HALO_RADIUS = 6        # piksel kanvas: sisa bayangan di luar radius ini dibuang
MIN_BLOB_AREA = 100  # bingkai/kilau desain; bercak lebih kecil dibuang
# Sisa cincin yang terlepas di bawah pita selalu dibuang: tidak ada objek
# yang boleh melayang di area tengah-bawah pita, berapa pun ukurannya.
UNDER_RIBBON_TOP = 0.70  # persen tinggi kanvas: mulai dari sini dianggap bawah pita
UNDER_RIBBON_HALF = 0.22  # persen lebar kanvas: setengah lebar area tengah
HOLE_MARGIN = 0.6    # piksel: lubang dimulai sedikit di dalam logam
HOLE_OVERLAP = 0.5   # persen: foto menyalip sedikit ke bawah logam

img = Image.open(SRC).convert('RGB')
pixels = np.asarray(img).astype(np.float32)
HEIGHT, WIDTH, _ = pixels.shape
border = np.concatenate([
    pixels[0:8].reshape(-1, 3), pixels[-8:].reshape(-1, 3),
    pixels[:, 0:8].reshape(-1, 3), pixels[:, -8:].reshape(-1, 3),
])
background = np.median(border, axis=0)
distance = np.sqrt(((pixels - background) ** 2).sum(axis=2))


def boundary_points(cx, cy, radius_max=220):
    """Titik tepi dalam logam untuk tiap derajat dari pusat lubang."""
    points = []
    for degree in range(360):
        angle = np.deg2rad(degree)
        cos_a, sin_a = np.cos(angle), np.sin(angle)
        for radius in np.arange(18, radius_max, 0.5):
            y, x = cy + radius * sin_a, cx + radius * cos_a
            if not (0 <= y < HEIGHT and 0 <= x < WIDTH):
                break
            if distance[int(round(y)), int(round(x))] > 55:
                points.append((x, y))
                break
    return np.array(points)


def fit_ellipse(points):
    """Elips sejajar sumbu: a1*x^2 + a2*y^2 + a3*x + a4*y = 1."""
    x, y = points[:, 0], points[:, 1]
    matrix = np.c_[x * x, y * y, x, y]
    solution, *_ = np.linalg.lstsq(matrix, np.ones(len(x)), rcond=None)
    a1, a2, a3, a4 = solution
    cx, cy = -a3 / (2 * a1), -a4 / (2 * a2)
    norm = 1 + a3 ** 2 / (4 * a1) + a4 ** 2 / (4 * a2)
    return cx, cy, float(np.sqrt(norm / a1)), float(np.sqrt(norm / a2))


def hole_ellipse(band):
    x0, x1, y0, y1 = band
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    points = boundary_points(cx, cy)
    if len(points) < 60:
        raise RuntimeError('cincin logam tidak terdeteksi')
    cx, cy, rx, ry = fit_ellipse(points)
    for _ in range(4):
        spread = np.hypot((points[:, 0] - cx) / rx, (points[:, 1] - cy) / ry)
        keep = np.abs(spread - 1) < 0.18
        cx, cy, rx, ry = fit_ellipse(points[keep])
        points = boundary_points(cx, cy)
        spread = np.hypot((points[:, 0] - cx) / rx, (points[:, 1] - cy) / ry)
        keep = np.abs(spread - 1) < 0.18
        cx, cy, rx, ry = fit_ellipse(points[keep])
    return cx, cy, rx, ry


def components(mask):
    """Label komponen 8-terhubung; kembalikan daftar (label, ukuran, cx, cy)."""
    height, width = mask.shape
    labels = np.zeros((height, width), np.int32)
    found = []
    current = 0
    for y in range(height):
        for x in range(width):
            if not mask[y, x] or labels[y, x]:
                continue
            current += 1
            labels[y, x] = current
            queue = deque([(y, x)])
            size = 0
            sum_x = 0
            sum_y = 0
            while queue:
                cy, cx = queue.popleft()
                size += 1
                sum_x += cx
                sum_y += cy
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < height and 0 <= nx < width and mask[ny, nx] and not labels[ny, nx]:
                            labels[ny, nx] = current
                            queue.append((ny, nx))
            found.append((current, size, sum_x / size, sum_y / size))
    return labels, found


def under_ribbon(cx, cy):
    """True bila titik berada di area tengah-bawah pita (di bawah cincin)."""
    return cy >= UNDER_RIBBON_TOP * CANVAS and abs(cx - CANVAS / 2.0) <= UNDER_RIBBON_HALF * CANVAS


def dilate(mask, radius):
    out = mask.copy()
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            if dy * dy + dx * dx <= radius * radius:
                out |= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
    return out


def content_box(band):
    x0, x1, y0, y1 = band
    ys, xs = np.nonzero(distance[y0:y1 + 1, x0:x1 + 1] > MATTE_LO)
    return x0 + xs.min(), x0 + xs.max(), y0 + ys.min(), y0 + ys.max()


frames = {}
for tier, band in BANDS.items():
    cx, cy, rx, ry = hole_ellipse(band)
    frames[tier] = dict(cx=cx, cy=cy, rx=rx, ry=ry, box=content_box(band))
    print(f'VIP{tier}: pusat=({cx:.2f},{cy:.2f}) lubang rx={rx:.2f} ry={ry:.2f}')

# Skala bersama: lubang tiap bingkai jadi sama besar, bingkai terbesar tetap masuk kanvas
half_units = max(
    max(abs(f['cx'] - f['box'][0]), abs(f['cx'] - f['box'][1]),
        abs(f['cy'] - f['box'][2]), abs(f['cy'] - f['box'][3])) / np.hypot(f['rx'], f['ry'])
    for f in frames.values()
) * 1.10
hole_radius = CANVAS / (2.0 * half_units)
print(f'half_units={half_units:.3f} jari-jari lubang kanvas={hole_radius:.1f}px')

layout = {}
for tier, f in frames.items():
    mean_radius = np.hypot(f['rx'], f['ry'])
    scale = hole_radius / mean_radius
    grid_x, grid_y = np.meshgrid(
        (np.arange(CANVAS) - CANVAS / 2) / scale + f['cx'],
        (np.arange(CANVAS) - CANVAS / 2) / scale + f['cy'],
    )

    sample_x = np.clip(grid_x, 0, WIDTH - 1.001)
    sample_y = np.clip(grid_y, 0, HEIGHT - 1.001)
    x0i, y0i = sample_x.astype(int), sample_y.astype(int)
    x1i = np.minimum(x0i + 1, WIDTH - 1)
    y1i = np.minimum(y0i + 1, HEIGHT - 1)
    wx, wy = sample_x - x0i, sample_y - y0i

    def bilinear(field):
        return (field[y0i, x0i] * (1 - wy) * (1 - wx) + field[y1i, x0i] * wy * (1 - wx)
                + field[y0i, x1i] * (1 - wy) * wx + field[y1i, x1i] * wy * wx)

    source = np.stack([bilinear(pixels[..., c]) for c in range(3)], axis=-1)
    sampled_distance = bilinear(distance)
    alpha = np.clip((sampled_distance - MATTE_LO) / (MATTE_HI - MATTE_LO), 0, 1)

    # bayangan jatuh di sekitar bingkai dibuang: tepi lunak hanya dipertahankan
    # beberapa piksel dari inti bingkai (logam terang atau bagian berwarna)
    high = source.max(axis=2)
    chroma = (high - source.min(axis=2)) / np.maximum(high, 1)
    core = (sampled_distance > BODY_DISTANCE) | (
        (chroma > BODY_CHROMA) & (sampled_distance > BODY_CHROMA_DISTANCE)
    )
    fade = np.ones(alpha.shape, np.float32)
    for step in range(1, HALO_RADIUS + 1):
        ring = dilate(core, step) & ~dilate(core, step - 1)
        fade[ring] = max(0.0, 1.0 - step / (HALO_RADIUS + 0.5))
    alpha = alpha * fade

    # buang selaput dan bercak: hanya komponen besar yang disimpan
    labels, found = components(alpha > 0.5)
    keep = np.zeros(labels.shape, bool)
    for label, size, comp_cx, comp_cy in found:
        if size >= MIN_BLOB_AREA:
            keep |= labels == label
    alpha = np.where(keep, alpha, 0)

    # sisa cincin yang benar-benar terlepas (ada celah kosong) di area bawah pita
    # dibuang: pita harus menutupi cincin tanpa lengkungan yang menyembul
    labels, found = components(alpha > 0)
    if found:
        biggest = max(found, key=lambda item: item[1])[0]
        for label, size, comp_cx, comp_cy in found:
            if label != biggest and size >= 4 and under_ribbon(comp_cx, comp_cy):
                alpha[labels == label] = 0

    # tutup lubang kecil di dalam logam (lubang wajah jauh lebih besar)
    transparent = alpha < 0.5
    labels, found = components(transparent)
    edge_labels = set(labels[0]) | set(labels[-1]) | set(labels[:, 0]) | set(labels[:, -1])
    for label, size, comp_cx, comp_cy in found:
        if label not in edge_labels and size < 2000:
            alpha[labels == label] = 1.0

    # potong sisa bingkai tetangga yang ikut tersampel di pinggir kanvas
    bx0, bx1, by0, by1 = f['box']
    outside = (grid_x < bx0 - 3) | (grid_x > bx1 + 3) | (grid_y < by0 - 3) | (grid_y > by1 + 3)
    alpha[outside] = 0

    # lubang wajah: elips dalam cincin logam dibuat transparan bersih
    radial = np.hypot((grid_x - f['cx']) / f['rx'], (grid_y - f['cy']) / f['ry'])
    feather = 1.5 / max(hole_radius, 1)
    alpha *= np.clip((radial - 1 + feather) / feather, 0, 1)
    alpha[radial <= 1 - feather] = 0

    # bersihkan warna tepi dari warna latar
    safe = np.maximum(alpha, 1e-3)[..., None]
    unmixed = np.clip((source - background * (1 - alpha[..., None])) / safe, 0, 255)
    blend = np.clip((alpha - 0.15) / 0.5, 0, 1)[..., None]
    colour = source * (1 - blend) + unmixed * blend

    out = np.zeros((CANVAS, CANVAS, 4), np.float32)
    out[..., :3] = colour
    out[..., 3] = alpha * 255
    Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), 'RGBA').save(
        f'{OUT}/vip{tier}.png', optimize=True
    )

    layout[tier] = (
        2 * f['rx'] * scale / CANVAS * 100 + HOLE_OVERLAP,
        2 * f['ry'] * scale / CANVAS * 100 + HOLE_OVERLAP,
    )
    print(f'  -> vip{tier}.png skala={scale:.3f} lubang={layout[tier][0]:.1f}x{layout[tier][1]:.1f}%')

# Tabel final diukur dari PNG hasil (termasuk tepi anti-alias logam):
# python3 scripts/measure-frames.py
