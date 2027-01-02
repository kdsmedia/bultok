#!/usr/bin/env python3
"""Ukur lubang wajah tiap bingkai VIP untuk CSS .big-photo-avatar.

Membaca public/frames/vip1..5.png, memancarkan sinar dari tengah bingkai sampai
menyentuh logam, lalu mencocokkan elips (sumbu sejajar) ke titik-titik itu.
Hasilnya dicetak sebagai tabel FRAME_LAYOUT siap tempel di public/index.html:

    tier: { w, h }   -> lebar dan tinggi lubang dalam persen kotak bingkai

`w`/`h` sudah ditambah OVERLAP kecil supaya tepi foto menyelip di bawah logam.
Tanpa dependensi: PNG RGBA 8-bit dibaca sendiri.

Jalankan: python3 scripts/measure-frames.py

Untuk tabel yang dipakai aplikasi, pakai scripts/fit-frames.py: skrip itu juga
memastikan foto menutup seluruh lubang (tanpa latar tembus) dan tidak menyembul
ke area transparan bingkai, lalu scripts/check-frame-fit.py memverifikasinya.
"""

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRAMES = ROOT / 'public' / 'frames'
OVERLAP = 0.5
OPAQUE = 128


def read_png(path):
    data = path.read_bytes()
    pos, idat, header = 8, b'', None
    while pos < len(data):
        length = struct.unpack('>I', data[pos:pos + 4])[0]
        kind = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        if kind == b'IHDR':
            header = struct.unpack('>IIBBBBB', chunk)
        elif kind == b'IDAT':
            idat += chunk
        pos += 12 + length
    width, height, depth, color, _, _, interlace = header
    if depth != 8 or interlace != 0 or color != 6:
        raise SystemExit('%s: butuh PNG RGBA 8-bit tanpa interlace' % path.name)
    stride = width * 4
    raw = zlib.decompress(idat)
    out = bytearray(height * stride)
    previous = bytearray(stride)
    offset = 0
    for y in range(height):
        filter_type = raw[offset]
        offset += 1
        line = bytearray(raw[offset:offset + stride])
        offset += stride
        if filter_type == 1:
            for i in range(4, stride):
                line[i] = (line[i] + line[i - 4]) & 0xFF
        elif filter_type == 2:
            for i in range(stride):
                line[i] = (line[i] + previous[i]) & 0xFF
        elif filter_type == 3:
            for i in range(stride):
                left = line[i - 4] if i >= 4 else 0
                line[i] = (line[i] + ((left + previous[i]) >> 1)) & 0xFF
        elif filter_type == 4:
            for i in range(stride):
                left = line[i - 4] if i >= 4 else 0
                up = previous[i]
                corner = previous[i - 4] if i >= 4 else 0
                estimate = left + up - corner
                d_left = abs(estimate - left)
                d_up = abs(estimate - up)
                d_corner = abs(estimate - corner)
                if d_left <= d_up and d_left <= d_corner:
                    predicted = left
                elif d_up <= d_corner:
                    predicted = up
                else:
                    predicted = corner
                line[i] = (line[i] + predicted) & 0xFF
        out[y * stride:(y + 1) * stride] = line
        previous = line
    return width, height, out


def solve(matrix, vector):
    size = len(vector)
    rows = [list(matrix[i]) + [vector[i]] for i in range(size)]
    for col in range(size):
        pivot = max(range(col, size), key=lambda row: abs(rows[row][col]))
        rows[col], rows[pivot] = rows[pivot], rows[col]
        if abs(rows[col][col]) < 1e-12:
            raise SystemExit('elips tidak bisa dicocokkan')
        for row in range(size):
            if row == col:
                continue
            factor = rows[row][col] / rows[col][col]
            for k in range(col, size + 1):
                rows[row][k] -= factor * rows[col][k]
    return [rows[i][size] / rows[i][i] for i in range(size)]


def fit_ellipse(points):
    """Elips sejajar sumbu: a1*x^2 + a2*y^2 + a3*x + a4*y = 1."""
    normal = [[0.0] * 4 for _ in range(4)]
    rhs = [0.0] * 4
    for x, y in points:
        row = (x * x, y * y, x, y)
        for i in range(4):
            rhs[i] += row[i]
            for j in range(4):
                normal[i][j] += row[i] * row[j]
    a1, a2, a3, a4 = solve(normal, rhs)
    cx, cy = -a3 / (2 * a1), -a4 / (2 * a2)
    norm = 1 + a3 ** 2 / (4 * a1) + a4 ** 2 / (4 * a2)
    return cx, cy, math.sqrt(norm / a1), math.sqrt(norm / a2)


def measure(path):
    width, height, pixels = read_png(path)
    cx, cy = width / 2.0, height / 2.0
    points = []
    for degree in range(720):
        angle = math.radians(degree / 2.0)
        cos_a, sin_a = math.cos(angle), math.sin(angle)
        radius = 8.0
        while radius < min(width, height) / 2.0:
            x = int(round(cx + radius * cos_a))
            y = int(round(cy + radius * sin_a))
            if not (0 <= x < width and 0 <= y < height):
                break
            if pixels[(y * width + x) * 4 + 3] >= OPAQUE:
                points.append((x + 0.5, y + 0.5))
                break
            radius += 0.5
    if len(points) < 60:
        raise SystemExit('%s: cincin logam tidak terdeteksi' % path.name)

    ex, ey, rx, ry = fit_ellipse(points)
    for _ in range(3):
        keep = [
            point for point in points
            if abs(math.hypot((point[0] - ex) / rx, (point[1] - ey) / ry) - 1) < 0.15
        ]
        if len(keep) < 60:
            break
        ex, ey, rx, ry = fit_ellipse(keep)

    return 2 * rx / width * 100 + OVERLAP, 2 * ry / height * 100 + OVERLAP, ex / width * 100, ey / height * 100


def main():
    print('const FRAME_LAYOUT = {')
    for tier in range(1, 6):
        w, h, cx, cy = measure(FRAMES / ('vip%d.png' % tier))
        print('    %d: { w: %.1f, h: %.1f },   // pusat %.1f%%, %.1f%%' % (tier, w, h, cx, cy))
    print('};')


if __name__ == '__main__':
    main()
