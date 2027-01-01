#!/usr/bin/env python3
"""Ukur letak lubang wajah tiap bingkai VIP untuk CSS .big-photo-avatar.

Membaca public/frames/vip1..5.png, mencari bagian transparan yang tertutup
bingkai (komponen terbesar = lubang wajah), lalu mencetak tabel FRAME_LAYOUT
siap tempel di public/index.html:

    tier: { size, x, y }  ->  persen dari kotak bingkai

`size` = diameter lubang + OVERLAP supaya tepi foto menyelip di bawah cincin
logam, `x`/`y` = pusat lubang. Tanpa dependensi.

Jalankan: python3 scripts/measure-frames.py
"""

import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRAMES = ROOT / 'public' / 'frames'
OVERLAP = 0.6
TRANSPARENT = 26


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


def flood(width, height, start, transparent):
    marked = bytearray(width * height)
    stack = list(start)
    while stack:
        index = stack.pop()
        if marked[index] or not transparent[index]:
            continue
        marked[index] = 1
        x, y = index % width, index // width
        if x > 0:
            stack.append(index - 1)
        if x < width - 1:
            stack.append(index + 1)
        if y > 0:
            stack.append(index - width)
        if y < height - 1:
            stack.append(index + width)
    return marked


def measure(path):
    width, height, pixels = read_png(path)
    transparent = bytearray(width * height)
    for i in range(width * height):
        if pixels[i * 4 + 3] < TRANSPARENT:
            transparent[i] = 1

    border = [x for x in range(width)] + [(height - 1) * width + x for x in range(width)]
    border += [y * width for y in range(height)] + [y * width + width - 1 for y in range(height)]
    outside = flood(width, height, border, transparent)

    seen = bytearray(width * height)
    best = []
    for index in range(width * height):
        if seen[index] or outside[index] or not transparent[index]:
            continue
        component = flood(width, height, [index], transparent)
        members = [i for i, flag in enumerate(component) if flag]
        for i in members:
            seen[i] = 1
        if len(members) > len(best):
            best = members

    if not best:
        raise SystemExit('%s: lubang wajah tidak ditemukan' % path.name)

    xs = [i % width for i in best]
    ys = [i // width for i in best]
    diameter = max(xs) - min(xs) + 1
    center_x = (min(xs) + max(xs) + 1) / 2
    center_y = min(ys) + diameter / 2

    return (
        diameter / width * 100 + OVERLAP,
        center_x / width * 100,
        center_y / height * 100,
    )


def main():
    print('const FRAME_LAYOUT = {')
    for tier in range(1, 6):
        size, x, y = measure(FRAMES / ('vip%d.png' % tier))
        print('    %d: { size: %.1f, x: %.1f, y: %.1f },' % (tier, size, x, y))
    print('};')


if __name__ == '__main__':
    main()
