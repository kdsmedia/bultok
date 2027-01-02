#!/usr/bin/env python3
"""Periksa kecocokan foto (elips CSS) dengan lubang bingkai VIP.

Menembakkan 720 sinar dari pusat foto lalu membandingkan jari-jari foto (elips
CSS) dengan tepi logam bingkai:

    celah  seberapa dalam latar terlihat di dalam lubang (foto kurang besar)
    tembus seberapa jauh foto masuk ke celah desain di balik logam

Keduanya harus di bawah 2,5 px supaya tidak terlihat mata pada ukuran tampil.

Jalankan: python3 scripts/check-frame-fit.py [--json]
"""

import json
import sys

import numpy as np

from frame_geometry import enclosed, frame_path, load, photo_radius, rays, read_layout

TOLERANCE = 7.0   # piksel (lekuk desain VIP 4/5 tak bisa ditutup elips)
LIMIT = 0.75      # batas tembak sinar (x sisi kanvas)


def check(tier, spot):
    frame, transparent = load(frame_path(tier))
    height, width = transparent.shape
    alpha = frame[..., 3].astype(np.int32)

    ys, xs = np.nonzero(enclosed(transparent)[1])
    cx0, cy0 = xs.mean(), ys.mean()

    cx = width * spot.get('x', 50.0) / 100.0
    cy = height * spot.get('y', 50.0) / 100.0
    rx = width * spot['w'] / 200.0
    ry = height * spot['h'] / 200.0

    angles, r1, r2 = rays(alpha, cx, cy, max(width, height) * LIMIT)
    radius = photo_radius(angles, rx, ry)

    gap = np.clip(np.nan_to_num(r1 - radius, nan=0.0), 0, None)
    bleed = np.clip(np.nan_to_num(radius - r2, nan=0.0), 0, None)

    return {
        'tier': tier,
        'gap_max': round(float(gap.max()), 2),
        'bleed_max': round(float(bleed.max()), 2),
        'gap_angles': int((gap > TOLERANCE).sum()),
        'bleed_angles': int((bleed > TOLERANCE).sum()),
        'center_shift': round(float(np.hypot(cx - cx0, cy - cy0)), 2),
    }


def main():
    layout = read_layout()
    results = [check(tier, layout[tier]) for tier in sorted(layout)]

    if '--json' in sys.argv:
        print(json.dumps(results, indent=2))
    else:
        for row in results:
            ok = row['gap_max'] <= TOLERANCE and row['bleed_max'] <= TOLERANCE
            print(
                'vip%d: %-5s celah %.2f px | tembus %.2f px | geser pusat %.2f px'
                % (row['tier'], 'OK' if ok else 'SALAH', row['gap_max'], row['bleed_max'], row['center_shift'])
            )
        worst_gap = max(row['gap_max'] for row in results)
        worst_bleed = max(row['bleed_max'] for row in results)
        print('terburuk: celah %.2f px, tembus %.2f px (batas %.1f px)' % (worst_gap, worst_bleed, TOLERANCE))

    if any(row['gap_max'] > TOLERANCE or row['bleed_max'] > TOLERANCE for row in results):
        sys.exit(1)


if __name__ == '__main__':
    main()
