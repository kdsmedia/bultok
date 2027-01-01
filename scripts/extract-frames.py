"""Potong bingkai VIP 1-5 dari 1798551411048.jpg menjadi PNG transparan.

Jalankan dari root proyek:  python3 scripts/extract-frames.py
Butuh numpy dan Pillow. BANDS berisi kotak pencarian tiap bingkai pada
gambar sumber; pusat dan jari-jari lubang dideteksi otomatis dari cincin
logam, sehingga foto profil bisa dipasang tepat di lubang bingkai.
Skrip mencetak HOLE_DIAMETER_FRACTION, nilai itu dipakai di CSS
.big-photo-avatar (lebar foto = persentase dari kotak bingkai).
"""
import numpy as np
from PIL import Image

SRC = '1798551411048.jpg'
OUT = 'public/frames'
CANVAS = 512

img = Image.open(SRC).convert('RGB')
a = np.asarray(img).astype(np.float32)
H, W, _ = a.shape
bg = np.median(np.concatenate([a[0:8].reshape(-1, 3), a[-8:].reshape(-1, 3),
                               a[:, 0:8].reshape(-1, 3), a[:, -8:].reshape(-1, 3)]), axis=0)
dist = np.sqrt(((a - bg) ** 2).sum(axis=2))
lum = a.mean(axis=2)

BANDS = {
    1: (81, 327, 250, 535),
    2: (385, 637, 250, 535),
    3: (690, 947, 250, 535),
    4: (200, 479, 615, 915),
    5: (535, 836, 615, 915),
}


def ray_hits(cx, cy, rmax=200):
    pts = []
    for deg in range(0, 360, 2):
        t = np.deg2rad(deg)
        for r in np.arange(25, rmax, 0.5):
            y, x = cy + r * np.sin(t), cx + r * np.cos(t)
            if not (0 <= y < H and 0 <= x < W):
                break
            if dist[int(round(y)), int(round(x))] > 60 and lum[int(round(y)), int(round(x))] > 55:
                pts.append((x, y))
                break
    return np.array(pts)


def fit_circle(pts):
    x, y = pts[:, 0], pts[:, 1]
    A = np.c_[2 * x, 2 * y, np.ones(len(x))]
    b = x ** 2 + y ** 2
    sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    cx, cy = sol[0], sol[1]
    return cx, cy, np.sqrt(sol[2] + cx ** 2 + cy ** 2)


def hole_circle(x0, x1, y0, y1):
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    pts = ray_hits(cx, cy)
    if len(pts) < 30:
        raise RuntimeError('cincin tidak terdeteksi')
    r = float(np.median(np.hypot(pts[:, 0] - cx, pts[:, 1] - cy)))
    for _ in range(4):
        keep = np.abs(np.hypot(pts[:, 0] - cx, pts[:, 1] - cy) - r) < 0.18 * r
        cx, cy, r = fit_circle(pts[keep])
        pts = ray_hits(cx, cy)
        keep = np.abs(np.hypot(pts[:, 0] - cx, pts[:, 1] - cy) - r) < 0.18 * r
        cx, cy, r = fit_circle(pts[keep])
    return cx, cy, r


def dilate(mask, radius):
    out = mask.copy()
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            if dy * dy + dx * dx <= radius * radius:
                out |= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
    return out


def bbox_of(x0, x1, y0, y1):
    ys, xs = np.nonzero(dist[y0:y1 + 1, x0:x1 + 1] > 45)
    return x0 + xs.min(), x0 + xs.max(), y0 + ys.min(), y0 + ys.max()


frames = {}
for k, band in BANDS.items():
    cx, cy, r = hole_circle(*band)
    frames[k] = dict(cx=cx, cy=cy, r=r, box=bbox_of(*band))
    print(f"VIP{k}: pusat=({cx:.2f},{cy:.2f}) r_lubang={r:.2f} bbox={frames[k]['box']}")

half_units = max(max(abs(f['cx'] - f['box'][0]), abs(f['cx'] - f['box'][1]),
                     abs(f['cy'] - f['box'][2]), abs(f['cy'] - f['box'][3])) + 8
                 for f in frames.values()) / min(f['r'] for f in frames.values()) * 1.02
hole_px = CANVAS / (2.0 * half_units)
print(f'half_units={half_units:.3f} r_keluaran={hole_px:.1f}px')

for k, f in frames.items():
    scale = hole_px / f['r']
    gx, gy = np.meshgrid((np.arange(CANVAS) - CANVAS / 2) / scale + f['cx'],
                         (np.arange(CANVAS) - CANVAS / 2) / scale + f['cy'])

    fx = np.clip(gx, 0, W - 1.001)
    fy = np.clip(gy, 0, H - 1.001)
    x0i, y0i = fx.astype(int), fy.astype(int)
    x1i, y1i = np.minimum(x0i + 1, W - 1), np.minimum(y0i + 1, H - 1)
    wx, wy = fx - x0i, fy - y0i

    def bilinear(field):
        return (field[y0i, x0i] * (1 - wy) * (1 - wx) + field[y1i, x0i] * wy * (1 - wx)
                + field[y0i, x1i] * (1 - wy) * wx + field[y1i, x1i] * wy * wx)

    src = np.stack([bilinear(a[..., c]) for c in range(3)], axis=-1)
    src_dist = bilinear(dist)
    src_lum = bilinear(lum)

    alpha = np.clip((src_dist - 32) / 30.0, 0, 1)
    glow = (np.clip((src_lum - 90) / 45.0, 0, 1) * np.clip((src_dist - 18) / 25.0, 0, 1)) * 0.8
    alpha = np.maximum(alpha, glow)

    # hanya kilau terang yang dipertahankan di luar badan bingkai; bayangan gelap dibuang
    halo = ~dilate(src_dist > 70, 3)
    keep = np.clip((src_lum - 95) / 30.0, 0, 1)
    alpha = np.where(halo, alpha * keep, alpha)
    alpha[alpha < 0.08] = 0

    rr = np.hypot(gx - f['cx'], gy - f['cy'])
    inside = rr < (f['r'] - 0.8)
    dark = np.clip((95 - src_lum) / 25.0, 0, 1)
    alpha = alpha * (1 - inside * dark)

    bx0, bx1, by0, by1 = f['box']
    alpha[(gx < bx0 - 5) | (gx > bx1 + 5) | (gy < by0 - 5) | (gy > by1 + 2)] = 0

    safe = np.maximum(alpha, 1e-3)[..., None]
    unmult = np.clip((src - bg * (1 - alpha[..., None])) / safe, 0, 255)
    w = np.clip((alpha - 0.2) / 0.4, 0, 1)[..., None]
    color = src * (1 - w) + unmult * w

    out = np.zeros((CANVAS, CANVAS, 4), np.float32)
    out[..., :3] = color
    out[..., 3] = alpha * 255
    Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), 'RGBA').save(f'{OUT}/vip{k}.png', optimize=True)
    print(f'  -> vip{k}.png skala={scale:.3f}')

print(f'HOLE_DIAMETER_FRACTION={2 * hole_px / CANVAS:.4f}')
