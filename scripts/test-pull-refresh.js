const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

const START = '// ---------- Tarik ke bawah untuk memuat ulang halaman ----------';
const END = 'function notifySoundEnded() {';

const blockStart = html.indexOf(START);
const blockEnd = html.indexOf(END, blockStart);
assert(blockStart !== -1 && blockEnd !== -1, 'blok tarik-untuk-muat-ulang tidak ditemukan di index.html');
const block = html.slice(blockStart, blockEnd);

const buttonStart = html.indexOf("const refreshButton = document.getElementById('refreshButton');");
const buttonEnd = html.indexOf("document.getElementById('settingsButton')", buttonStart);
assert(buttonStart !== -1 && buttonEnd !== -1, 'wiring tombol muat ulang tidak ditemukan di index.html');
const buttonSnippet = html.slice(buttonStart, buttonEnd);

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

function makeTarget(options = {}) {
    return {
        closest(selector) {
            if (options.inPopup && selector.includes('#settingsPopup')) {
                return {};
            }
            if (options.interactive && /button|input|select|textarea|a\b|label/.test(selector)) {
                return {};
            }
            return null;
        }
    };
}

function makeEvent(target, x, y, extra = {}) {
    const event = {
        clientX: x,
        clientY: y,
        target,
        isPrimary: true,
        pointerType: 'touch',
        button: 0,
        cancelable: true,
        prevented: 0,
        preventDefault() {
            event.prevented += 1;
        }
    };
    return Object.assign(event, extra);
}

function createHarness(options = {}) {
    const listeners = new Map();
    const reloads = [];

    const win = {
        scrollY: options.scrollY || 0,
        pageYOffset: options.scrollY || 0,
        location: {
            reload() {
                reloads.push(reloads.length + 1);
            }
        },
        addEventListener(type, handler, config) {
            if (!listeners.has(type)) {
                listeners.set(type, []);
            }
            listeners.get(type).push({ handler, config });
        },
        dispatch(type, event) {
            (listeners.get(type) || []).forEach((entry) => entry.handler(event));
            return event;
        },
        has(type) {
            return listeners.has(type);
        },
        configOf(type) {
            return (listeners.get(type) || []).map((entry) => entry.config || {});
        }
    };
    if (options.pointerEvents !== false) {
        win.PointerEvent = function PointerEvent() {};
    }

    const docElements = new Map();
    const doc = {
        scrollingElement: { scrollTop: options.scrollY || 0 },
        documentElement: { scrollTop: options.scrollY || 0 },
        getElementById(id) {
            if (!docElements.has(id)) {
                const handlers = {};
                docElements.set(id, {
                    id,
                    handlers,
                    addEventListener(type, handler) {
                        handlers[type] = handler;
                    },
                    fire(type, event) {
                        if (handlers[type]) {
                            handlers[type](event || {});
                        }
                    }
                });
            }
            return docElements.get(id);
        }
    };

    const factory = new Function(
        'window',
        'document',
        `${block}\n${buttonSnippet}\nreturn { pullEnd, pullCancel, reloadPage, trigger: () => PULL_TRIGGER };`
    );
    const api = factory(win, doc);

    return { win, doc, api, reloads, listeners };
}

async function run() {
    await test('tidak ada indikator visual apa pun', () => {
        for (const leftover of ['pullRefresh', 'pull-spinner', 'pull-label', 'pull-spin']) {
            assert(!html.includes(leftover), `sisa indikator "${leftover}" masih ada`);
        }
        assert(!/\.pull-[a-z]+\s*\{/.test(html), 'masih ada CSS indikator tarik');
        assert(!/tarik untuk memuat ulang/i.test(html), 'masih ada teks indikator');
        const forbidden = [
            ['createElement', 'membuat elemen baru'],
            ['appendChild', 'menambah elemen ke halaman'],
            ['innerHTML', 'mengubah isi halaman'],
            ['textContent', 'mengubah teks'],
            ['classList', 'mengubah kelas tampilan'],
            ['style.', 'mengubah gaya saat menarik']
        ];
        for (const [token, description] of forbidden) {
            assert(!block.includes(token), `blok tarik ${description} (${token})`);
        }
    });

    await test('memuat ulang setelah tarikan melewati batas', () => {
        assert(/const PULL_TRIGGER = \d+/.test(block), 'ambang pemicu tidak diatur');
        assert(/window\.location\.reload\(\)/.test(block), 'halaman tidak dimuat ulang');
        const trigger = Number(/const PULL_TRIGGER = (\d+)/.exec(block)[1]);
        assert(trigger > 0 && trigger <= 160, `ambang tarikan tidak wajar: ${trigger}`);
    });

    await test('deteksi dipasang di window sehingga tetap aktif saat layar penuh', () => {
        assert(/window\.addEventListener\('pointerdown'/.test(block), 'pointerdown tidak di window');
        assert(/window\.addEventListener\('pointermove'/.test(block), 'pointermove tidak di window');
        assert(/window\.addEventListener\('pointerup'/.test(block), 'pointerup tidak di window');
        assert(!/document\.body\.addEventListener/.test(block), 'deteksi terikat ke body');
        assert(!/fullscreenchange/.test(block), 'deteksi dimatikan saat layar penuh berubah');
        assert(!/document\.fullscreenElement/.test(block), 'deteksi dibatasi mode layar penuh');
    });

    await test('sentuhan tetap terdeteksi tanpa Pointer Events', () => {
        assert(/window\.addEventListener\('touchstart'/.test(block), 'touchstart tidak ada');
        assert(/window\.addEventListener\('touchmove'/.test(block), 'touchmove tidak ada');
        assert(/window\.addEventListener\('touchend'/.test(block), 'touchend tidak ada');
        assert(/touchmove[\s\S]{0,400}\{ passive: false \}/.test(block), 'touchmove harus non-pasif');
        assert(/event\.touches\.length > 1/.test(block), 'pinch-zoom tidak dikecualikan');
    });

    await test('tidak mengganggu scroll, tombol, input, slider, dan panel pengaturan', () => {
        assert(/PULL_IGNORE = 'button, input, select, textarea, a, label, '/.test(block), 'daftar elemen interaktif kurang');
        assert(block.includes('#settingsPopup'), 'panel pengaturan tidak dikecualikan');
        assert(/closest\(PULL_IGNORE\)/.test(block), 'pengecualian tidak dipakai');
        assert(/pageScrollTop\(\) > 0/.test(block), 'tarikan tidak dibatasi hanya di posisi teratas');
        assert(/dy < Math\.abs\(x - pullStart\.x\)/.test(block), 'geser mendatar tidak dikecualikan');
        assert(/event\.cancelable/.test(block), 'preventDefault dipanggil tanpa cek cancelable');
    });

    await test('tidak ada muat ulang ganda', () => {
        assert(/!pullLoading/.test(block), 'tidak ada kunci anti muat ulang ganda');
        assert(/pullLoading = true;[\s\S]{0,120}window\.location\.reload\(\)/.test(block), 'kunci dipasang setelah reload');
        assert(/if \(!pullStart \|\| pullLoading\)/.test(block), 'tarikan baru masih diproses saat memuat ulang');
    });

    await test('pull-to-refresh bawaan browser dimatikan', () => {
        assert(/overscroll-behavior-y:\s*contain/.test(html), 'pull-to-refresh bawaan masih aktif');
    });

    await test('tarikan panjang dari atas memuat ulang halaman', () => {
        const { win, reloads } = createHarness();
        win.dispatch('pointerdown', makeEvent(makeTarget(), 100, 10));
        win.dispatch('pointermove', makeEvent(makeTarget(), 100, 260));
        win.dispatch('pointerup', makeEvent(makeTarget(), 100, 260));
        assert.strictEqual(reloads.length, 1, `reload dipanggil ${reloads.length} kali`);
    });

    await test('tarikan pendek tidak memuat ulang', () => {
        const { win, reloads } = createHarness();
        win.dispatch('pointerdown', makeEvent(makeTarget(), 100, 10));
        win.dispatch('pointermove', makeEvent(makeTarget(), 100, 90));
        win.dispatch('pointerup', makeEvent(makeTarget(), 100, 90));
        assert.strictEqual(reloads.length, 0, 'reload terjadi padahal tarikan pendek');
    });

    await test('tarikan dari tombol atau panel pengaturan diabaikan', () => {
        const fromButton = createHarness();
        fromButton.win.dispatch('pointerdown', makeEvent(makeTarget({ interactive: true }), 100, 10));
        fromButton.win.dispatch('pointermove', makeEvent(makeTarget({ interactive: true }), 100, 300));
        fromButton.win.dispatch('pointerup', makeEvent(makeTarget({ interactive: true }), 100, 300));
        assert.strictEqual(fromButton.reloads.length, 0, 'tarikan dari tombol memicu reload');

        const fromPopup = createHarness();
        fromPopup.win.dispatch('pointerdown', makeEvent(makeTarget({ inPopup: true }), 100, 10));
        fromPopup.win.dispatch('pointermove', makeEvent(makeTarget({ inPopup: true }), 100, 300));
        fromPopup.win.dispatch('pointerup', makeEvent(makeTarget({ inPopup: true }), 100, 300));
        assert.strictEqual(fromPopup.reloads.length, 0, 'tarikan di panel pengaturan memicu reload');
    });

    await test('halaman yang sudah tergulir tidak ikut terpicu', () => {
        const { win, reloads } = createHarness({ scrollY: 240 });
        win.dispatch('pointerdown', makeEvent(makeTarget(), 100, 10));
        win.dispatch('pointermove', makeEvent(makeTarget(), 100, 320));
        win.dispatch('pointerup', makeEvent(makeTarget(), 100, 320));
        assert.strictEqual(reloads.length, 0, 'reload terjadi saat halaman tidak di posisi teratas');
    });

    await test('geser mendatar tidak memicu muat ulang', () => {
        const { win, reloads } = createHarness();
        win.dispatch('pointerdown', makeEvent(makeTarget(), 100, 10));
        win.dispatch('pointermove', makeEvent(makeTarget(), 320, 60));
        win.dispatch('pointerup', makeEvent(makeTarget(), 320, 60));
        assert.strictEqual(reloads.length, 0, 'geser mendatar memicu reload');
    });

    await test('tarikan berulang saat memuat ulang hanya sekali', () => {
        const { win, reloads } = createHarness();
        win.dispatch('pointerdown', makeEvent(makeTarget(), 100, 10));
        win.dispatch('pointermove', makeEvent(makeTarget(), 100, 260));
        win.dispatch('pointerup', makeEvent(makeTarget(), 100, 260));
        win.dispatch('pointerdown', makeEvent(makeTarget(), 100, 10));
        win.dispatch('pointermove', makeEvent(makeTarget(), 100, 400));
        win.dispatch('pointerup', makeEvent(makeTarget(), 100, 400));
        assert.strictEqual(reloads.length, 1, `reload dipanggil ${reloads.length} kali`);
    });

    await test('gestur normal tidak dihalangi preventDefault', () => {
        const { win } = createHarness();
        const small = makeEvent(makeTarget(), 100, 20);
        win.dispatch('pointerdown', makeEvent(makeTarget(), 100, 10));
        win.dispatch('pointermove', small);
        assert.strictEqual(small.prevented, 0, 'geser kecil dihalangi');

        const pull = makeEvent(makeTarget(), 100, 200);
        win.dispatch('pointermove', pull);
        assert(pull.prevented >= 1, 'tarikan aktif tidak dihalangi sehingga muncul pull-to-refresh bawaan');
    });

    await test('mode sentuh murni tetap memuat ulang', () => {
        const { win, reloads } = createHarness({ pointerEvents: false });
        assert(win.has('touchstart'), 'touchstart tidak terpasang');
        const start = makeEvent(makeTarget(), 50, 5);
        start.touches = [{ clientX: 50, clientY: 5 }];
        const move = makeEvent(makeTarget(), 50, 260);
        move.touches = [{ clientX: 50, clientY: 260 }];
        win.dispatch('touchstart', start);
        win.dispatch('touchmove', move);
        win.dispatch('touchend', makeEvent(makeTarget(), 50, 260));
        assert.strictEqual(reloads.length, 1, 'sentuhan tidak memicu reload');
        assert(move.prevented >= 1, 'sentuhan tidak dihalangi saat menarik');

        const pinch = createHarness({ pointerEvents: false });
        const two = makeEvent(makeTarget(), 50, 5);
        two.touches = [{ clientX: 50, clientY: 5 }, { clientX: 80, clientY: 5 }];
        pinch.win.dispatch('touchstart', two);
        const move2 = makeEvent(makeTarget(), 50, 300);
        move2.touches = [{ clientX: 50, clientY: 300 }];
        pinch.win.dispatch('touchmove', move2);
        pinch.win.dispatch('touchend', move2);
        assert.strictEqual(pinch.reloads.length, 0, 'pinch-zoom memicu reload');
    });

    await test('tombol muat ulang tersedia di samping ikon layar penuh', () => {
        assert(html.includes('id="refreshButton"'), 'tombol muat ulang tidak ada');
        assert(/aria-label="Muat ulang halaman"/.test(html), 'tombol muat ulang tanpa label aksesibilitas');
        assert(/title="Muat ulang halaman"/.test(html), 'tombol muat ulang tanpa tooltip');
        assert(/id="refreshButton"[\s\S]{0,400}<svg/.test(html), 'ikon tombol muat ulang tidak ada');

        const iconStart = html.indexOf('id="refreshButton"');
        const iconBlock = html.slice(iconStart, html.indexOf('</button>', iconStart));
        assert.strictEqual((iconBlock.match(/<path/g) || []).length, 2, 'ikon harus berupa busur + ujung panah');
        assert(!iconBlock.includes('<polyline'), 'ikon panah ganda lama tidak dipakai lagi');
        assert(/fill="currentColor"/.test(iconBlock), 'ujung panah ikon tidak solid');
        assert(/#refreshButton \{\s*right: 136px;\s*\}/.test(html), 'posisi tombol muat ulang tidak di samping fullscreen');
        assert(/#fullscreenButton \{\s*right: 78px;\s*\}/.test(html), 'posisi tombol fullscreen berubah');
        assert(/#settingsButton,\s*#refreshButton,\s*#fullscreenButton \{/.test(html), 'gaya tombol tidak seragam');
        assert(/#refreshButton svg,\s*#fullscreenButton svg \{/.test(html), 'ukuran ikon tombol tidak seragam');
        assert(/#refreshButton:hover/.test(html), 'efek hover tombol muat ulang tidak ada');
        assert(/reloadPage\(\)/.test(buttonSnippet), 'tombol tidak memanggil muat ulang');
    });

    await test('tombol muat ulang memakai kunci yang sama dengan tarikan', () => {
        assert(/function reloadPage\(\)[\s\S]{0,160}if \(pullLoading\)[\s\S]{0,120}pullLoading = true;/.test(block), 'reloadPage tanpa kunci');
        assert(/pullEnd\(\)[\s\S]{0,400}reloadPage\(\)/.test(block), 'tarikan tidak memakai reloadPage');
        assert(/event\.preventDefault\(\)[\s\S]{0,80}reloadPage\(\)/.test(buttonSnippet), 'klik tombol tidak dicegah defaultnya');
    });

    await test('klik tombol muat ulang bekerja dan tidak berulang', () => {
        const { doc, reloads } = createHarness();
        const button = doc.getElementById('refreshButton');
        assert(button, 'tombol muat ulang tidak terpasang');
        button.fire('click', { preventDefault() {} });
        assert.strictEqual(reloads.length, 1, `reload dipanggil ${reloads.length} kali`);
        button.fire('click', { preventDefault() {} });
        assert.strictEqual(reloads.length, 1, 'klik kedua masih memicu muat ulang');
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

run();
