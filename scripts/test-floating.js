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
    const match = new RegExp(`const ${name} = (\\d+);`).exec(html);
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

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

run();
