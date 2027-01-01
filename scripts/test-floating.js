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
        const ORBIT_MARGIN = ${extractNumber('ORBIT_MARGIN')};
        const ORBIT_RADIUS = ${extractNumber('ORBIT_RADIUS')};
        const ORBIT_WOBBLE = ${extractNumber('ORBIT_WOBBLE')};
        const CHICK_SPACING = ${extractNumber('CHICK_SPACING')};
        ${extractFunction(html, 'orbitOffset')}
        ${extractFunction(html, 'trailPointAtDistance')}
        return { orbitOffset, trailPointAtDistance, ORBIT_PERIOD_MS, ORBIT_RAMP_MS, CHICK_SPACING };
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
        return {
            formationPoint,
            formationAt,
            separatePoints,
            chickTargetFor,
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
        const { orbitOffset } = createOrbitHarness();
        const start = orbitOffset(0, 1920, 1080, 620);
        assert(Math.abs(start.x) < 0.001 && Math.abs(start.y) < 0.001, 'titik awal bukan di tengah');
        const early = orbitOffset(300, 1920, 1080, 620);
        assert(Math.hypot(early.x, early.y) < 120, 'radius langsung melompat jauh');
    });

    await test('foto besar berputar mengelilingi layar dan tetap utuh di dalam layar', () => {
        const { orbitOffset, ORBIT_PERIOD_MS } = createOrbitHarness();
        const width = 1920;
        const height = 1080;
        const size = 620;
        const quadrants = new Set();
        let maxX = 0;
        let maxY = 0;
        for (let elapsed = 0; elapsed <= ORBIT_PERIOD_MS; elapsed += 50) {
            const point = orbitOffset(elapsed, width, height, size);
            assert(
                Math.abs(point.x) <= (width - size) / 2,
                `foto keluar layar mendatar: ${Math.round(point.x)}px`
            );
            assert(
                Math.abs(point.y) <= (height - size) / 2,
                `foto keluar layar tegak: ${Math.round(point.y)}px`
            );
            maxX = Math.max(maxX, Math.abs(point.x));
            maxY = Math.max(maxY, Math.abs(point.y));
            quadrants.add(`${point.x >= 0 ? 'k' : 'b'}${point.y >= 0 ? 'a' : 't'}`);
        }
        assert(quadrants.size === 4, `tidak mengelilingi layar, hanya ${quadrants.size} kuadran`);
        assert(maxX > (width - size) / 4, `putaran mendatar terlalu sempit: ${Math.round(maxX)}px`);
        assert(maxY > (height - size) / 4, `putaran tegak terlalu sempit: ${Math.round(maxY)}px`);
    });

    await test('10 foto kecil berbaris di belakang induk dengan jarak tetap', () => {
        const { trailPointAtDistance, CHICK_SPACING } = createOrbitHarness();
        const trail = [];
        for (let step = 0; step <= 200; step += 1) {
            trail.push({ x: step * 10, y: 0, time: step * 16, distance: step * 10 });
        }
        let previousX = Infinity;
        for (let index = 0; index < 10; index += 1) {
            const distance = (index + 1) * CHICK_SPACING;
            const point = trailPointAtDistance(trail, distance);
            const newest = trail[trail.length - 1];
            assert(point, `anak ayam ${index + 1} tidak dapat titik`);
            const gap = Math.hypot(newest.x - point.x, newest.y - point.y);
            assert(
                Math.abs(gap - distance) < 10,
                `jarak anak ayam ${index + 1} meleset: ${Math.round(gap)}px != ${distance}px`
            );
            assert(point.x < previousX, 'barisan anak ayam tidak berurutan di belakang induk');
            previousX = point.x;
        }
    });

    await test('jejak kosong atau terlalu pendek tetap aman', () => {
        const { trailPointAtDistance } = createOrbitHarness();
        assert.strictEqual(trailPointAtDistance([], 200), null);
        const trail = [
            { x: 0, y: 0, time: 0, distance: 0 },
            { x: 5, y: 0, time: 16, distance: 5 }
        ];
        assert.deepStrictEqual(trailPointAtDistance(trail, 900), trail[0]);
        assert.strictEqual(trailPointAtDistance(trail, 0).x, 5);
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

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

run();
