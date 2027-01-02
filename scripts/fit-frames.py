#!/usr/bin/env python3
"""Hitung FRAME_LAYOUT presisi untuk tiap bingkai VIP.

Foto profil digambar browser sebagai elips (border-radius 50%). Elips itu harus
menutup lubang wajah sampai ke logam (kalau tidak, latar terlihat sebagai celah),
tetapi tidak boleh masuk ke celah desain di balik logam (sela antara cincin,
dedaunan, dan pita) karena foto akan terlihat tembus di sana.

Metode: dari pusat lubang ditembakkan 720 sinar. Tiap sudut dicatat
    r1 = ujung area tembus pertama -> foto wajib mencapai r1 (kalau tidak: celah)
    r2 = awal area tembus kedua    -> foto wajib berhenti sebelum r2 (kalau tidak: tembus)
Lalu dicari elips terkecil yang memenuhi r1 <= r <= r2 pada semua sudut.

Jalankan: python3 scripts/fit-frames.py
"""

import math

import numpy as np

from frame_geometry import enclosed, frame_path, load, read_layout

ANGLES = 720
OPAQUE = 200          # alpha >= ini dianggap logam padat
TUCK = 3.5            # piksel: toleransi menyelip ke garis tipis desain
MIN_GAP_SAMPLES = 10  # area tembus < 5 px dianggap garis tipis desain
MAX_GAP = 3.5         # piksel: celah latar maksimum yang boleh tersisa


def rays(alpha, cx, cy, max_radius):
    """r1 (ujung tembus pertama) dan r2 (awal tembus lebar berikutnya)."""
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


def search(alpha, centers, x_radii, y_radii, limit):
    found = None
    for cx, cy in centers:
        angles, r1, r2 = rays(alpha, cx, cy, limit)
        cos2 = np.cos(angles) ** 2
        sin2 = np.sin(angles) ** 2
        for rx in x_radii:
            base = cos2 / (rx * rx)
            for ry in y_radii:
                radius = 1.0 / np.sqrt(base + sin2 / (ry * ry))
                gap = np.clip(np.nan_to_num(r1 - radius, nan=0.0), 0, None)
                bleed = np.clip(np.nan_to_num(radius - r2, nan=0.0), 0, None)
                if gap.max() > MAX_GAP or bleed.max() > TUCK:
                    continue
                score = rx * ry
                if found is None or score < found[0]:
                    found = (score, cx, cy, rx, ry)
    return found


def main():
    layout = read_layout()

    print('const FRAME_LAYOUT = {')
    for tier in sorted(layout):
        frame, transparent = load(frame_path(tier))
        _, hole = enclosed(transparent)
        height, width = transparent.shape
        alpha = frame[..., 3].astype(np.int32)
        limit = max(width, height) * 0.7

        ys, xs = np.nonzero(hole)
        cx0, cy0 = xs.mean(), ys.mean()

        coarse = [
            (cx0 + dx, cy0 + dy)
            for dy in np.arange(-6.0, 6.5, 2.0)
            for dx in np.arange(-6.0, 6.5, 2.0)
        ]
        best = search(alpha, coarse, np.arange(108.0, 161.0, 2.0), np.arange(108.0, 156.0, 2.0), limit)

        if best is not None:
            _, cx, cy, rx, ry = best
            fine = [
                (cx + dx, cy + dy)
                for dy in np.arange(-2.0, 2.25, 0.5)
                for dx in np.arange(-2.0, 2.25, 0.5)
            ]
            refined = search(
                alpha, fine,
                np.arange(rx - 2.5, rx + 2.75, 0.5),
                np.arange(ry - 2.5, ry + 2.75, 0.5),
                limit,
            )
            if refined is not None:
                best = refined

        if best is None:
            print('    // vip%d: tidak ada elips yang pas' % tier)
            continue

        _, cx, cy, rx, ry = best
        print(
            '    %d: { w: %.1f, h: %.1f, x: %.2f, y: %.2f },'
            % (
                tier,
                2 * (rx + TUCK) / width * 100,
                2 * (ry + TUCK) / height * 100,
                cx / width * 100,
                cy / height * 100,
            )
        )
        print('#   vip%d: elips %.2fx%.2f px di (%.1f, %.1f)' % (tier, rx, ry, cx, cy))
    print('};')


if __name__ == '__main__':
    main()
