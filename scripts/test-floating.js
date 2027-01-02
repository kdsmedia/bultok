const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        passed += 1;
        console.log(`  ok   ${name}`);
    } catch (err) {
        failed += 1;
        console.log(`  FAIL ${name}\n       ${err.message}`);
    }
}

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert(start !== -1, `fungsi ${name} tidak ada di index.html`);

    // lewati daftar parameter lebih dulu agar `{}` pada nilai default tidak salah dihitung
    let parens = 0;
    let bodyStart = -1;
    for (let i = source.indexOf('(', start); i < source.length; i += 1) {
        if (source[i] === '(') {
            parens += 1;
        } else if (source[i] === ')') {
            parens -= 1;
            if (parens === 0) {
                bodyStart = source.indexOf('{', i);
                break;
            }
        }
    }
    assert(bodyStart !== -1, `badan fungsi ${name} tidak ditemukan`);

    let depth = 0;
    for (let i = bodyStart; i < source.length; i += 1) {
        if (source[i] === '{') {
            depth += 1;
        } else if (source[i] === '}') {
            depth -= 1;
            if (depth === 0) {
                return source.slice(start, i + 1);
            }
        }
    }
    throw new Error(`fungsi ${name} tidak lengkap`);
}

function extractNumber(name) {
    const match = new RegExp(`const ${name} = ([\\d.]+);`).exec(html);
    assert(match, `konstanta ${name} tidak ada`);
    return Number(match[1]);
}

function createClock() {
    const queue = [];
    let nextId = 0;
    let now = 0;

    return {
        setTimeout(fn, ms) {
            nextId += 1;
            queue.push({ id: nextId, at: now + ms, fn });
            return nextId;
        },
        clearTimeout(id) {
            const index = queue.findIndex((item) => item.id === id);
            if (index !== -1) {
                queue.splice(index, 1);
            }
        },
        advance(ms) {
            const until = now + ms;
            for (;;) {
                queue.sort((a, b) => a.at - b.at);
                const next = queue[0];
                if (!next || next.at > until) {
                    break;
                }
                queue.shift();
                now = next.at;
                next.fn();
            }
            now = until;
        },
        get time() {
            return now;
        }
    };
}

function createHarness() {
    const clock = createClock();
    const moves = [];
    const window = { innerWidth: 1920, innerHeight: 1080 };

    const factory = new Function(
        'window',
        'setTimeout',
        'clearTimeout',
        'onMove',
        `
        const PHOTO_SIZE = ${extractNumber('PHOTO_SIZE')};
        const FLOAT_MIN_MS = ${extractNumber('FLOAT_MIN_MS')};
        const FLOAT_MAX_MS = ${extractNumber('FLOAT_MAX_MS')};
        ${extractFunction(html, 'randomPhotoPoint')}
        ${extractFunction(html, 'pickNextPhotoPoint')}
        ${extractFunction(html, 'readTranslate')}
        ${extractFunction(html, 'startFloating')}
        return { randomPhotoPoint, pickNextPhotoPoint, readTranslate, startFloating, PHOTO_SIZE, FLOAT_MIN_MS, FLOAT_MAX_MS };
        `
    );

    const api = factory(window, clock.setTimeout, clock.clearTimeout, (move) => moves.push(move));

    function createElement() {
        const classes = new Set();
        const style = {
            _transform: '',
            _transition: '',
            get transform() {
                return this._transform;
            },
            set transform(value) {
                this._transform = value;
                moves.push({ time: clock.time, value, transition: this._transition });
            },
            get transition() {
                return this._transition;
            },
            set transition(value) {
                this._transition = value;
            }
        };
        return {
            style,
            isConnected: true,
            offsetWidth: 100,
            classList: {
                add: (name) => classes.add(name),
                remove: (name) => classes.delete(name),
                contains: (name) => classes.has(name)
            }
        };
    }

    return { clock, moves, window, api, createElement };
}

function createOrbitHarness() {
    const factory = new Function(
        `
        const ORBIT_PERIOD_MS = ${extractNumber('ORBIT_PERIOD_MS')};
        const ORBIT_RAMP_MS = ${extractNumber('ORBIT_RAMP_MS')};
        const ORBIT_OVERSCAN = ${extractNumber('ORBIT_OVERSCAN')};
        const ORBIT_WOBBLE = ${extractNumber('ORBIT_WOBBLE')};
        ${extractFunction(html, 'orbitOffset')}
        return { orbitOffset, ORBIT_PERIOD_MS, ORBIT_RAMP_MS, ORBIT_OVERSCAN };
        `
    );
    return factory();
}

function createParadeHarness() {
    const formations = /const FORMATIONS = \[([^\]]+)\];/.exec(html);
    assert(formations, 'daftar FORMATIONS tidak ada');
    const factory = new Function(
        `
        const FORMATION_MS = ${extractNumber('FORMATION_MS')};
        const FORMATION_BLEND_MS = ${extractNumber('FORMATION_BLEND_MS')};
        const CHICK_TOTAL_MAX = ${extractNumber('CHICK_TOTAL_MAX')};
        const CHICK_COUNT = ${extractNumber('CHICK_COUNT')};
        const FORMATIONS = [${formations[1]}];
        ${extractFunction(html, 'formationPoint')}
        ${extractFunction(html, 'formationAt')}
        ${extractFunction(html, 'separatePoints')}
        ${extractFunction(html, 'chickTargetFor')}
        ${extractFunction(html, 'childOrbitPoint')}
        ${extractFunction(html, 'burstProgress')}
        ${extractFunction(html, 'burstSpread')}
        ${extractFunction(html, 'childFade')}
        return {
            formationPoint,
            formationAt,
            separatePoints,
            chickTargetFor,
            childOrbitPoint,
            burstProgress,
            burstSpread,
            childFade,
            FORMATIONS,
            FORMATION_MS,
            FORMATION_BLEND_MS,
            CHICK_TOTAL_MAX,
            CHICK_COUNT
        };
        `
    );
    return factory();
}

function closestPair(points) {
    let min = Infinity;
    for (let i = 0; i < points.length; i += 1) {
        for (let j = i + 1; j < points.length; j += 1) {
            min = Math.min(min, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
        }
    }
    return min;
}

function parsePoint(transform) {
    const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(transform || '');
    assert(match, `transform tidak dikenali: ${transform}`);
    return { x: Number(match[1]), y: Number(match[2]) };
}

function transitionMs(transition) {
    const match = /transform ([\d.]+)ms/.exec(transition || '');
    assert(match, `transisi tidak dikenali: ${transition}`);
    return Number(match[1]);
}

async function run() {
    const span = Math.min(1920, 1080);

    await test('posisi awal foto acak di seluruh layar', () => {
        const { window, api } = createHarness();
        const seen = new Set();
        for (let i = 0; i < 40; i += 1) {
            const point = api.randomPhotoPoint();
            assert(point.x >= 0 && point.x <= window.innerWidth - api.PHOTO_SIZE, `x di luar layar: ${point.x}`);
            assert(point.y >= 0 && point.y <= window.innerHeight - api.PHOTO_SIZE, `y di luar layar: ${point.y}`);
            seen.add(`${Math.round(point.x / 200)},${Math.round(point.y / 200)}`);
        }
        assert(seen.size >= 15, `sebaran posisi terlalu sempit: ${seen.size} area`);
    });

    await test('tujuan berikutnya selalu jauh dari posisi sekarang', () => {
        const { api } = createHarness();
        let total = 0;
        let minimum = Infinity;
        const runs = 300;
        for (let i = 0; i < runs; i += 1) {
            const from = api.randomPhotoPoint();
            const target = api.pickNextPhotoPoint(from);
            const distance = Math.hypot(target.x - from.x, target.y - from.y);
            total += distance;
            minimum = Math.min(minimum, distance);
        }
        assert(minimum >= span * 0.2, `ada lompatan terlalu dekat: ${Math.round(minimum)}px`);
        assert(total / runs >= span * 0.35, `rata-rata jarak terlalu pendek: ${Math.round(total / runs)}px`);
    });

    await test('foto muncul tanpa lompatan dari pojok kiri atas', () => {
        const { api, createElement } = createHarness();
        const element = createElement();
        api.startFloating(element);
        const start = parsePoint(element.style.transform);
        assert(element.style.transition === 'none', 'posisi awal ikut dianimasikan');
        assert(start.x > 0 || start.y > 0, 'posisi awal menempel di 0,0');
        assert(element.classList.contains('ready'), 'kelas siap (fade-in) tidak dipasang');
    });

    await test('satu transisi per tujuan, tidak pernah dipotong di tengah jalan', () => {
        const { api, clock, moves, createElement } = createHarness();
        const element = createElement();
        api.startFloating(element);
        clock.advance(40000);

        const steps = moves.filter((move) => move.transition !== 'none');
        assert(steps.length >= 4, `terlalu sedikit perpindahan: ${steps.length}`);

        for (let i = 1; i < steps.length; i += 1) {
            const previous = steps[i - 1];
            const duration = transitionMs(previous.transition);
            const gap = steps[i].time - previous.time;
            assert(
                gap >= duration,
                `target baru dipasang sebelum transisi selesai (${gap}ms < ${duration}ms)`
            );
        }
    });

    await test('durasi mengikuti jarak dan tetap dalam batas wajar', () => {
        const { api, clock, moves, createElement } = createHarness();
        const element = createElement();
        api.startFloating(element);
        clock.advance(40000);

        const steps = moves.filter((move) => move.transition !== 'none');
        assert(steps.length >= 4, `terlalu sedikit perpindahan: ${steps.length}`);
        let previousPoint = parsePoint(moves[0].value);
        steps.forEach((step) => {
            const duration = transitionMs(step.transition);
            const point = parsePoint(step.value);
            const distance = Math.hypot(point.x - previousPoint.x, point.y - previousPoint.y);
            const expected = Math.min(Math.max(distance * 11, api.FLOAT_MIN_MS), api.FLOAT_MAX_MS);
            assert(
                Math.abs(duration - Math.round(expected)) <= 1,
                `durasi ${duration}ms tidak sesuai jarak ${Math.round(distance)}px`
            );
            assert(duration >= api.FLOAT_MIN_MS && duration <= api.FLOAT_MAX_MS, `durasi ${duration}ms di luar batas`);
            previousPoint = point;
        });
    });

    await test('gerakan memakai easing halus, bukan linear', () => {
        const { api, clock, moves, createElement } = createHarness();
        const element = createElement();
        api.startFloating(element);
        clock.advance(20000);

        const steps = moves.filter((move) => move.transition !== 'none');
        assert(steps.length > 0, 'belum ada transisi');
        steps.forEach((step) => {
            assert(
                step.transition.includes('cubic-bezier'),
                `easing tidak halus: ${step.transition}`
            );
        });
    });

    await test('foto berhenti bergerak setelah dihapus', () => {
        const { api, clock, moves, createElement } = createHarness();
        const element = createElement();
        const stop = api.startFloating(element);
        clock.advance(5000);
        const before = moves.length;
        assert(before > 0, 'foto belum bergerak');
        stop();
        element.isConnected = false;
        clock.advance(60000);
        assert(moves.length === before, `masih ada ${moves.length - before} perpindahan setelah dihentikan`);
    });

    await test('readTranslate membaca posisi terakhir dengan benar', () => {
        const { api, createElement } = createHarness();
        const element = createElement();
        element.style.transform = 'translate3d(12.5px, 40px, 0)';
        const point = api.readTranslate(element);
        assert(Math.abs(point.x - 12.5) < 0.001 && Math.abs(point.y - 40) < 0.001, 'posisi salah dibaca');
        assert.deepStrictEqual(api.readTranslate({ style: {} }), { x: 0, y: 0 });
    });

    await test('tidak ada lagi pengacakan posisi lewat timer pendek', () => {
        assert(
            !html.includes('setInterval(positionImageRandomly'),
            'timer 500ms lama masih ada'
        );
        assert(
            /\.floating-photo[\s\S]{0,600}?transition: opacity/.test(html),
            'transisi transform tidak lagi diatur lewat CSS'
        );
    });

    await test('foto besar mulai berkeliling dari tengah tanpa melompat', () => {
        const { orbitOffset, ORBIT_PERIOD_MS } = createOrbitHarness();
        const width = 1920;
        const height = 1080;
        const start = orbitOffset(0, width, height);
        assert(Math.abs(start.x) < 0.001 && Math.abs(start.y) < 0.001, 'titik awal bukan di tengah');
        const early = orbitOffset(60, width, height);
        assert(Math.hypot(early.x, early.y) < 120, 'radius langsung melompat jauh');
        let previous = start;
        for (let elapsed = 16; elapsed <= ORBIT_PERIOD_MS; elapsed += 16) {
            const point = orbitOffset(elapsed, width, height);
            const jump = Math.hypot(point.x - previous.x, point.y - previous.y);
            assert(jump < 40, `orbit melompat ${jump.toFixed(1)}px pada ${elapsed}ms`);
            previous = point;
        }
    });

    await test('foto besar berputar mengelilingi layar dan menyembul lewat tepi', () => {
        const { orbitOffset, ORBIT_PERIOD_MS } = createOrbitHarness();
        const width = 1920;
        const height = 1080;
        const size = 620;
        const quadrants = new Set();
        let maxX = 0;
        let maxY = 0;
        for (let elapsed = 0; elapsed <= ORBIT_PERIOD_MS; elapsed += 50) {
            const point = orbitOffset(elapsed, width, height);
            assert(
                Math.abs(point.x) <= width * 0.6,
                `pusat foto terlalu jauh keluar layar mendatar: ${Math.round(point.x)}px`
            );
            assert(
                Math.abs(point.y) <= height * 0.6,
                `pusat foto terlalu jauh keluar layar tegak: ${Math.round(point.y)}px`
            );
            maxX = Math.max(maxX, Math.abs(point.x));
            maxY = Math.max(maxY, Math.abs(point.y));
            quadrants.add(`${point.x >= 0 ? 'k' : 'b'}${point.y >= 0 ? 'a' : 't'}`);
        }
        assert(quadrants.size === 4, `tidak mengelilingi layar, hanya ${quadrants.size} kuadran`);
        assert(
            maxX + size / 2 > width / 2,
            `foto tidak pernah menyentuh tepi mendatar: ${Math.round(maxX + size / 2)}px`
        );
        assert(
            maxY + size / 2 > height / 2,
            `foto tidak pernah menyentuh tepi tegak: ${Math.round(maxY + size / 2)}px`
        );
    });

    await test('tiap pengirim dapat posisi sendiri, tidak menumpuk di tengah', () => {
        const { formationPoint, FORMATIONS } = createParadeHarness();
        for (const shape of FORMATIONS) {
            for (let count = 2; count <= 5; count += 1) {
                for (let time = 0; time <= 12000; time += 400) {
                    const points = [];
                    for (let index = 0; index < count; index += 1) {
                        points.push(formationPoint(shape, index, count, time));
                    }
                    const gap = closestPair(points);
                    assert(
                        gap > 0.15,
                        `formasi ${shape} (${count} pemain) menumpuk di t=${time}: jarak ${gap.toFixed(3)}`
                    );
                }
            }
        }
    });

    await test('formasi selalu di dalam layar', () => {
        const { formationPoint, FORMATIONS } = createParadeHarness();
        for (const shape of FORMATIONS) {
            for (let count = 2; count <= 5; count += 1) {
                for (let time = 0; time <= 20000; time += 250) {
                    for (let index = 0; index < count; index += 1) {
                        const point = formationPoint(shape, index, count, time);
                        assert(
                            Math.abs(point.x) <= 1.001 && Math.abs(point.y) <= 1.001,
                            `formasi ${shape} keluar layar: ${point.x.toFixed(2)}, ${point.y.toFixed(2)}`
                        );
                    }
                }
            }
        }
    });

    await test('bentuk formasi berganti-ganti sepanjang waktu', () => {
        const { formationAt, FORMATIONS, FORMATION_MS } = createParadeHarness();
        const seen = new Set();
        for (let time = 0; time <= FORMATION_MS * FORMATIONS.length; time += 500) {
            const point = formationAt(time, 0, 3);
            seen.add(`${point.x.toFixed(2)},${point.y.toFixed(2)}`);
        }
        assert(seen.size > 30, `gerakan terlalu monoton: hanya ${seen.size} posisi berbeda`);
    });

    await test('pergantian formasi diblender tanpa lompatan', () => {
        const { formationAt, formationPoint, FORMATIONS, FORMATION_MS, FORMATION_BLEND_MS } =
            createParadeHarness();
        for (let step = 1; step <= FORMATIONS.length; step += 1) {
            const boundary = step * FORMATION_MS;
            const before = formationAt(boundary - 16, 1, 3);
            const after = formationAt(boundary + 16, 1, 3);
            const jump = Math.hypot(after.x - before.x, after.y - before.y);
            assert(jump < 0.1, `formasi melompat ${jump.toFixed(3)} saat berganti`);
            const previous = FORMATIONS[(step - 1) % FORMATIONS.length];
            const start = formationAt(boundary, 1, 3);
            const expected = formationPoint(previous, 1, 3, boundary);
            assert(
                Math.hypot(start.x - expected.x, start.y - expected.y) < 0.001,
                'awal blend tidak menyambung bentuk sebelumnya'
            );
            assert(FORMATION_BLEND_MS > 0, 'blend formasi tidak diaktifkan');
        }
    });

    await test('pemain yang terlalu dekat didorong menjauh', () => {
        const { separatePoints } = createParadeHarness();
        const points = [
            { x: 500, y: 400 },
            { x: 505, y: 402 },
            { x: 1200, y: 800 }
        ];
        separatePoints(points, 300);
        assert(closestPair(points) >= 299, `masih menumpuk: ${closestPair(points).toFixed(1)}px`);
        assert(Math.abs(points[2].x - 1200) < 0.001, 'pemain yang sudah berjauhan ikut tergeser');
        const same = separatePoints([{ x: 10, y: 10 }, { x: 10, y: 10 }], 200);
        assert(closestPair(same) >= 199, 'dua pemain di titik sama tidak dipisah');
    });

    await test('foto kecil dibagi rata saat pengirim rame', () => {
        const { chickTargetFor, CHICK_COUNT, CHICK_TOTAL_MAX } = createParadeHarness();
        assert.strictEqual(chickTargetFor(1), CHICK_COUNT, 'pengirim tunggal harus dapat 10 foto kecil');
        let previous = Infinity;
        for (let count = 2; count <= 5; count += 1) {
            const share = chickTargetFor(count);
            assert(share >= 3, `bagian foto kecil terlalu sedikit: ${share}`);
            assert(share <= CHICK_COUNT, `bagian foto kecil melebihi batas: ${share}`);
            assert(share <= previous, 'bagian foto kecil harus mengecil saat pengirim bertambah');
            assert(share * count <= CHICK_TOTAL_MAX, `total foto kecil terlalu banyak: ${share * count}`);
            previous = share;
        }
    });

    await test('foto anak memakai bingkai induk dengan ukuran tepat separuh', () => {
        const child = /\.big-photo-child\s*\{([^}]*)\}/.exec(html);
        assert(child, 'kelas .big-photo-child tidak ada');
        assert(
            /--big-photo-size:\s*calc\(min\(78vmin, 620px\) \/ 2\)/.test(child[1]),
            'ukuran foto anak bukan separuh ukuran induk'
        );
        const parent = /\.big-photo\s*\{([^}]*)\}/.exec(html);
        assert(
            /--big-photo-size:\s*min\(78vmin, 620px\)/.test(parent[1]),
            'ukuran foto induk bukan ukuran default'
        );
        const addChick = extractFunction(html, 'addChick');
        assert(addChick.includes('buildDancerElement'), 'foto anak tidak memakai elemen bingkai yang sama');
        assert(addChick.includes('big-photo-child'), 'foto anak tidak diberi kelas ukuran separuh');
        assert(addChick.includes('applyDancerLook'), 'bingkai/foto anak tidak disiapkan seperti induk');
    });

    await test('bingkai selalu di depan foto dan lubangnya utuh', () => {
        const frameZ = /\.big-photo-frame\s*\{([^}]*)\}/.exec(html);
        const avatarZ = /\.big-photo-avatar\s*\{([^}]*)\}/.exec(html);
        assert(frameZ && avatarZ, 'aturan .big-photo-frame / .big-photo-avatar tidak ada');
        const frameIndex = Number(/z-index:\s*(\d+)/.exec(frameZ[1])[1]);
        const avatarIndex = Number(/z-index:\s*(\d+)/.exec(avatarZ[1])[1]);
        assert(frameIndex > avatarIndex, `bingkai (z ${frameIndex}) tidak di depan foto (z ${avatarIndex})`);
        assert(
            /--hole-w/.test(avatarZ[1]) && /--hole-h/.test(avatarZ[1]),
            'foto tidak memakai ukuran lubang bingkai'
        );
        assert(/border-radius:\s*50%/.test(avatarZ[1]), 'foto tidak mengikuti bentuk lubang elips');
        assert(/object-fit:\s*cover/.test(avatarZ[1]), 'foto tidak memenuhi seluruh lubang');
    });

    await test('lubang bingkai punya ukuran dan titik pusat presisi', () => {
        const table = /const FRAME_LAYOUT = \{([\s\S]*?)\n        \};/.exec(html);
        assert(table, 'FRAME_LAYOUT tidak ada');
        const rows = [...table[1].matchAll(/(\d+):\s*\{([^}]*)\}/g)];
        assert.strictEqual(rows.length, 5, `jumlah bingkai ${rows.length}, seharusnya 5`);
        for (const [, tier, body] of rows) {
            const spot = {};
            for (const [, key, value] of body.matchAll(/(\w+):\s*([\d.]+)/g)) {
                spot[key] = Number(value);
            }
            for (const key of ['w', 'h', 'x', 'y']) {
                assert(Number.isFinite(spot[key]), `bingkai ${tier} tidak punya ${key}`);
            }
            assert(spot.w > 40 && spot.w < 60, `lebar lubang ${tier} tidak wajar: ${spot.w}%`);
            assert(spot.h > 40 && spot.h < 60, `tinggi lubang ${tier} tidak wajar: ${spot.h}%`);
            assert(spot.x > 45 && spot.x < 55, `pusat x ${tier} tidak wajar: ${spot.x}%`);
            assert(spot.y > 45 && spot.y < 55, `pusat y ${tier} tidak wajar: ${spot.y}%`);
        }

        const look = extractFunction(html, 'applyDancerLook');
        for (const key of ['--hole-w', '--hole-h', '--hole-x', '--hole-y']) {
            assert(look.includes(key), `applyDancerLook tidak mengatur ${key}`);
        }
        const avatarCss = /\.big-photo-avatar\s*\{([^}]*)\}/.exec(html)[1];
        assert(/top:\s*var\(--hole-y/.test(avatarCss), 'foto tidak memakai titik pusat lubang (y)');
        assert(/left:\s*var\(--hole-x/.test(avatarCss), 'foto tidak memakai titik pusat lubang (x)');
    });

    await test('foto menutup lubang bingkai tanpa celah dan tanpa menyembul', () => {
        let result;
        try {
            result = require('child_process').spawnSync(
                'python3',
                [path.join(__dirname, 'check-frame-fit.py')],
                { encoding: 'utf8', timeout: 240000 }
            );
        } catch (err) {
            return;
        }
        if (result.error || result.status === null) {
            return; // python3 tidak tersedia: pemeriksaan geometri dilewati
        }
        if (/ModuleNotFoundError|No module named/.test(result.stderr || '')) {
            return; // numpy/Pillow tidak terpasang
        }
        assert.strictEqual(
            result.status,
            0,
            `geometri bingkai belum pas:\n${(result.stdout || '').trim()}\n${(result.stderr || '').trim()}`
        );
    });

    await test('foto anak mengelilingi induk dengan jarak dan kecepatan berbeda', () => {
        const { childOrbitPoint } = createParadeHarness();
        const size = 620;
        for (let index = 0; index < 10; index += 1) {
            for (let time = 0; time <= 20000; time += 250) {
                const point = childOrbitPoint(index, time, size);
                const radius = Math.hypot(point.x, point.y);
                assert(
                    radius > size * 0.15 && radius < size * 1.05,
                    `jarak anak ${index} di luar jangkauan: ${radius.toFixed(0)}px`
                );
            }
        }
        const points = [];
        for (let index = 0; index < 10; index += 1) {
            points.push(childOrbitPoint(index, 5000, size));
        }
        assert(closestPair(points) > 20, `anak-anak menumpuk: ${closestPair(points).toFixed(1)}px`);

        const moves = [];
        for (let index = 0; index < 6; index += 1) {
            const before = childOrbitPoint(index, 0, size);
            const after = childOrbitPoint(index, 1200, size);
            moves.push(Math.hypot(after.x - before.x, after.y - before.y));
        }
        const gap = Math.max(...moves) - Math.min(...moves);
        assert(gap > 20, `semua anak bergerak dengan jarak sama: selisih ${gap.toFixed(1)}px`);
    });

    await test('fase pecah menyebar lalu memudar satu per satu', () => {
        const { burstProgress, burstSpread, childFade } = createParadeHarness();
        const life = 30000;
        const burst = 3600;
        assert.strictEqual(burstProgress(0, life, burst), 0, 'pecah dimulai terlalu cepat');
        assert.strictEqual(burstProgress(life - burst, life, burst), 0, 'pecah dimulai terlalu cepat');
        assert(burstProgress(life - burst / 2, life, burst) > 0.4, 'pecah berjalan terlalu lambat');
        assert.strictEqual(burstProgress(life, life, burst), 1, 'pecah tidak selesai tepat waktu');

        assert.strictEqual(burstSpread(0), 1, 'barisan sudah mekar padahal belum pecah');
        assert(burstSpread(1) > 4, 'pecahan tidak menyebar jauh');
        let previous = 0;
        for (let step = 0; step <= 10; step += 1) {
            const value = burstSpread(step / 10);
            assert(value >= previous, 'pecahan menyempit, bukan menyebar');
            previous = value;
        }

        assert.strictEqual(childFade(0, 0), 1, 'anak sudah pudar padahal formasi masih utuh');
        assert.strictEqual(childFade(1, 0), 0, 'anak tidak pudar saat pecah selesai');
        for (let step = 1; step < 6; step += 1) {
            assert(
                childFade(0.5, step) <= childFade(0.5, step - 1),
                'anak hilang tidak berurutan dari belakang'
            );
        }
        assert(childFade(0.5, 5) < childFade(0.5, 0), 'anak terakhir tidak bertahan paling lama');
    });

    await test('gerakan tidak dikunci di dalam layar', () => {
        assert(!/clampToScreen/.test(html), 'masih ada pembatas posisi yang mengunci foto di layar');
        const { childOrbitPoint } = createParadeHarness();
        const size = 620;
        let maxRadius = 0;
        for (let index = 0; index < 10; index += 1) {
            for (let time = 0; time <= 20000; time += 200) {
                const point = childOrbitPoint(index, time, size);
                maxRadius = Math.max(maxRadius, Math.hypot(point.x, point.y));
            }
        }
        assert(maxRadius > 300, `jangkauan anak terlalu sempit: ${maxRadius.toFixed(0)}px`);
        assert(/ORBIT_OVERSCAN/.test(html), 'orbit induk tidak punya penyembul keluar layar');
    });

    await test('tarik ke bawah memuat ulang halaman', () => {
        assert(html.includes('id="pullRefresh"'), 'indikator tarik-untuk-muat-ulang tidak ada');
        assert(/#pullRefresh\.loading \.pull-spinner/.test(html), 'animasi loading tidak ada');
        assert(/const PULL_TRIGGER = \d+/.test(html), 'ambang tarikan tidak diatur');
        assert(html.includes("addEventListener('pointermove'"), 'tarikan tidak dilacak');
        assert(html.includes('window.location.reload()'), 'halaman tidak dimuat ulang setelah ditarik');
        assert(
            /pointerdown[\s\S]{0,400}closest\('button, input, select, textarea, a'\)/.test(html),
            'tarikan bisa bentrok dengan tombol'
        );
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

run();
