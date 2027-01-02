const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const FRAME_DIR = path.join(__dirname, '..', 'public', 'frames');
const INDEX = path.join(__dirname, '..', 'public', 'index.html');
const SIZE = 512;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Dekoder PNG minimal (8-bit RGBA, tanpa interlace) supaya tes tidak butuh dependensi.
function decodePng(file) {
    const buf = fs.readFileSync(file);
    assert(buf.subarray(0, 8).equals(PNG_SIG), `${path.basename(file)} bukan berkas PNG`);

    let offset = 8;
    let width = 0;
    let height = 0;
    let depth = 0;
    let colorType = 0;
    let interlace = 0;
    const chunks = [];

    while (offset + 8 <= buf.length) {
        const length = buf.readUInt32BE(offset);
        const type = buf.toString('ascii', offset + 4, offset + 8);
        const data = buf.subarray(offset + 8, offset + 8 + length);
        if (type === 'IHDR') {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            depth = data[8];
            colorType = data[9];
            interlace = data[12];
        } else if (type === 'IDAT') {
            chunks.push(data);
        } else if (type === 'IEND') {
            break;
        }
        offset += 12 + length;
    }

    assert.strictEqual(depth, 8, `${path.basename(file)} harus PNG 8-bit`);
    assert.strictEqual(colorType, 6, `${path.basename(file)} harus PNG RGBA`);
    assert.strictEqual(interlace, 0, `${path.basename(file)} tidak boleh interlace`);

    const raw = zlib.inflateSync(Buffer.concat(chunks));
    const bpp = 4;
    const stride = width * bpp;
    const pixels = Buffer.alloc(height * stride);
    let prev = Buffer.alloc(stride);

    for (let y = 0; y < height; y++) {
        const rowStart = y * (stride + 1);
        const filter = raw[rowStart];
        const line = Buffer.from(raw.subarray(rowStart + 1, rowStart + 1 + stride));
        for (let i = 0; i < stride; i += 1) {
            const left = i >= bpp ? line[i - bpp] : 0;
            const up = prev[i];
            const upLeft = i >= bpp ? prev[i - bpp] : 0;
            let value = line[i];
            if (filter === 1) {
                value += left;
            } else if (filter === 2) {
                value += up;
            } else if (filter === 3) {
                value += (left + up) >> 1;
            } else if (filter === 4) {
                const p = left + up - upLeft;
                const pa = Math.abs(p - left);
                const pb = Math.abs(p - up);
                const pc = Math.abs(p - upLeft);
                value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
            } else {
                assert.strictEqual(filter, 0, `${path.basename(file)} memakai filter tak dikenal: ${filter}`);
            }
            line[i] = value & 0xff;
        }
        line.copy(pixels, y * stride);
        prev = line;
    }

    return { width, height, pixels };
}

function alphaMask({ width, height, pixels }) {
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i += 1) {
        mask[i] = pixels[i * 4 + 3] > 0 ? 1 : 0;
    }
    return mask;
}

function components(mask, width, height) {
    const labels = new Int32Array(mask.length);
    const found = [];
    const stack = [];
    let current = 0;

    for (let start = 0; start < mask.length; start += 1) {
        if (!mask[start] || labels[start]) {
            continue;
        }
        current += 1;
        let count = 0;
        let minX = width;
        let maxX = -1;
        let minY = height;
        let maxY = -1;
        let sumX = 0;
        let sumY = 0;
        labels[start] = current;
        stack.push(start);

        while (stack.length) {
            const index = stack.pop();
            const x = index % width;
            const y = (index - x) / width;
            count += 1;
            sumX += x;
            sumY += y;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);

            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
                        continue;
                    }
                    const neighbour = ny * width + nx;
                    if (mask[neighbour] && !labels[neighbour]) {
                        labels[neighbour] = current;
                        stack.push(neighbour);
                    }
                }
            }
        }

        found.push({
            count,
            minX,
            maxX,
            minY,
            maxY,
            centerX: sumX / count,
            centerY: sumY / count
        });
    }

    return found.sort((a, b) => b.count - a.count);
}

// Area tengah-bawah pita: sumbu x dekat tengah, di bawah 70% tinggi kanvas.
function isBottomCenterBlob(blob, width, height) {
    return Math.abs(blob.centerX - width / 2) <= width * 0.22 && blob.centerY >= height * 0.7;
}

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed += 1;
        console.log(`  ok   ${name}`);
    } catch (err) {
        failed += 1;
        console.log(`  FAIL ${name}\n       ${err.message}`);
    }
}

function run() {
    const frames = [1, 2, 3, 4, 5].map((tier) => {
        const file = path.join(FRAME_DIR, `vip${tier}.png`);
        assert(fs.existsSync(file), `bingkai VIP ${tier} tidak ada`);
        const image = decodePng(file);
        const mask = alphaMask(image);
        return { tier, image, blobs: components(mask, image.width, image.height) };
    });

    test('semua bingkai VIP 1-5 berukuran 512x512 RGBA', () => {
        for (const { tier, image } of frames) {
            assert.strictEqual(image.width, SIZE, `VIP ${tier} lebarnya ${image.width}`);
            assert.strictEqual(image.height, SIZE, `VIP ${tier} tingginya ${image.height}`);
        }
    });

    test('tidak ada objek terlepas di area tengah bawah pita', () => {
        for (const { tier, image, blobs } of frames) {
            const strays = blobs.filter((blob) => isBottomCenterBlob(blob, image.width, image.height));
            const detail = strays
                .map((b) => `${b.count}px x[${b.minX}-${b.maxX}] y[${b.minY}-${b.maxY}]`)
                .join(', ');
            assert.strictEqual(strays.length, 0, `VIP ${tier} masih punya sisa objek melayang: ${detail}`);
        }
    });

    test('objek utama tiap bingkai menutupi seluruh kanvas', () => {
        for (const { tier, image, blobs } of frames) {
            const main = blobs[0];
            assert(main, `VIP ${tier} tidak punya objek utama`);
            const width = main.maxX - main.minX + 1;
            const height = main.maxY - main.minY + 1;
            assert(width >= SIZE * 0.6, `VIP ${tier} terlalu sempit: ${width}px`);
            assert(height >= SIZE * 0.6, `VIP ${tier} terlalu pendek: ${height}px`);
        }
    });

    test('index.html memuat bingkai dengan versi cache terbaru', () => {
        const html = fs.readFileSync(INDEX, 'utf8');
        const match = html.match(/const FRAME_VERSION = (\d+);/);
        assert(match, 'FRAME_VERSION tidak ditemukan di index.html');
        assert(Number(match[1]) >= 7, `FRAME_VERSION masih ${match[1]}, naikkan agar gambar bingkai baru dipakai`);
        assert(/frames\/vip\$\{tier\}\.png\?v=\$\{FRAME_VERSION\}/.test(html), 'URL bingkai tidak memakai versi');
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

run();
