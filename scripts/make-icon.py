"""Ikon aplikasi BULTOK.

Menggambar ikon 1024x1024 (lalu diperkecil ke beberapa ukuran) dengan bentuk
rounded-square, gradasi laut malam, huruf B tebal, dan titik LIVE merah.
Jalankan: python3 scripts/make-icon.py
"""

import os
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

SIZE = 1024
SUPERSAMPLE = 2  # gambar 2x lebih besar lalu diperkecil supaya tepi halus
W = SIZE * SUPERSAMPLE
OUT_DIR = os.path.join(os.path.dirname(__file__), '..', 'public', 'icon')
FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'

TOP = (10, 22, 36)
BOTTOM = (13, 45, 66)
CYAN = (53, 214, 255)
VIOLET = (124, 92, 255)
LIVE_RED = (255, 74, 94)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def vertical_gradient(size, top, bottom):
    image = Image.new('RGB', (size, size))
    draw = ImageDraw.Draw(image)
    for y in range(size):
        draw.line([(0, y), (size, y)], fill=lerp(top, bottom, y / max(1, size - 1)))
    return image


def radial_glow(size, center, radius, color, strength=1.0):
    """Lapisan cahaya melingkar dengan alpha memudar dari pusat."""
    layer = Image.new('L', (size, size), 0)
    draw = ImageDraw.Draw(layer)
    steps = 48
    for step in range(steps, 0, -1):
        ratio = step / steps
        r = radius * ratio
        alpha = int(255 * strength * (1 - ratio) ** 1.6)
        draw.ellipse(
            [center[0] - r, center[1] - r, center[0] + r, center[1] + r],
            fill=alpha
        )
    # blur besar menghilangkan cincin konsentris dari gradasi alpha bertahap
    layer = layer.filter(ImageFilter.GaussianBlur(size * 0.045))
    glow = Image.new('RGBA', (size, size), color + (0,))
    glow.putalpha(layer)
    return glow


def rounded_mask(size, radius):
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def build_master():
    # 1. latar rounded-square dengan gradasi vertikal
    base = vertical_gradient(W, TOP, BOTTOM).convert('RGBA')

    # 2. cahaya cyan di kiri atas dan ungu di kanan bawah
    base = Image.alpha_composite(base, radial_glow(W, (int(W * 0.22), int(W * 0.14)), int(W * 0.62), CYAN, 0.55))
    base = Image.alpha_composite(base, radial_glow(W, (int(W * 0.88), int(W * 0.92)), int(W * 0.58), VIOLET, 0.45))

    # 3. cincin tipis di dalam tepi supaya terlihat seperti lencana kaca
    ring = Image.new('RGBA', (W, W), (0, 0, 0, 0))
    inset = int(W * 0.055)
    ImageDraw.Draw(ring).rounded_rectangle(
        [inset, inset, W - 1 - inset, W - 1 - inset],
        radius=int(W * 0.20),
        outline=(255, 255, 255, 46),
        width=max(2, int(W * 0.006))
    )
    base = Image.alpha_composite(base, ring)

    # 4. huruf B dengan gradasi putih -> cyan muda dan bayangan lembut
    font = ImageFont.truetype(FONT_BOLD, int(W * 0.60))
    text = 'B'
    bbox = font.getbbox(text)
    text_w = bbox[2] - bbox[0]
    text_h = bbox[3] - bbox[1]
    pos = ((W - text_w) // 2 - bbox[0], int((W - text_h) / 2 - bbox[1] - W * 0.02))

    glyph_mask = Image.new('L', (W, W), 0)
    ImageDraw.Draw(glyph_mask).text(pos, text, font=font, fill=255)

    shadow = Image.new('RGBA', (W, W), (0, 0, 0, 0))
    shadow.paste((3, 12, 22, 150), (0, int(W * 0.012)), glyph_mask)
    shadow = shadow.filter(ImageFilter.GaussianBlur(W * 0.018))
    base = Image.alpha_composite(base, shadow)

    gradient = vertical_gradient(W, (255, 255, 255), (176, 244, 255)).convert('RGBA')
    base.paste(gradient, (0, 0), glyph_mask)

    # 5. titik LIVE merah dengan pendar, di kanan bawah huruf
    dot_center = (int(W * 0.735), int(W * 0.725))
    base = Image.alpha_composite(base, radial_glow(W, dot_center, int(W * 0.16), LIVE_RED, 0.85))
    dot_radius = int(W * 0.042)
    dot = Image.new('RGBA', (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(dot).ellipse(
        [dot_center[0] - dot_radius, dot_center[1] - dot_radius,
         dot_center[0] + dot_radius, dot_center[1] + dot_radius],
        fill=LIVE_RED + (255,)
    )
    base = Image.alpha_composite(base, dot)

    # 6. kilau kaca di bagian atas
    gloss = Image.new('RGBA', (W, W), (255, 255, 255, 0))
    ImageDraw.Draw(gloss).ellipse(
        [-int(W * 0.35), -int(W * 0.9), int(W * 1.35), int(W * 0.34)],
        fill=(255, 255, 255, 34)
    )
    base = Image.alpha_composite(base, gloss.filter(ImageFilter.GaussianBlur(W * 0.06)))

    # 7. potong ke bentuk rounded-square
    base.putalpha(rounded_mask(W, int(W * 0.225)))
    return base.resize((SIZE, SIZE), Image.LANCZOS)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    master = build_master()
    master.save(os.path.join(OUT_DIR, 'icon-1024.png'))

    for size in (512, 384, 192, 180, 96, 64, 32):
        master.resize((size, size), Image.LANCZOS).save(os.path.join(OUT_DIR, f'icon-{size}.png'))

    master.resize((256, 256), Image.LANCZOS).save(
        os.path.join(OUT_DIR, 'favicon.ico'),
        sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    )
    print('ikon dibuat di', os.path.abspath(OUT_DIR))


if __name__ == '__main__':
    main()
