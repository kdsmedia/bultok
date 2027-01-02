const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const welcomeJs = fs.readFileSync(path.join(root, 'public', 'welcome.js'), 'utf8');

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
    assert(start !== -1, `fungsi ${name} tidak ada`);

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

function createVolumeHarness() {
    const factory = new Function(
        `
        const DEFAULT_OUTPUT_VOLUME = 100;
        ${extractFunction(html, 'clampVolume')}
        ${extractFunction(html, 'volumeFactor')}
        return { clampVolume, volumeFactor, DEFAULT_OUTPUT_VOLUME };
        `
    );
    return factory();
}

async function run() {
    console.log('Volume keluaran suara');

    await test('nilai volume dirapikan ke 0-100', () => {
        const { clampVolume, DEFAULT_OUTPUT_VOLUME } = createVolumeHarness();
        assert.strictEqual(clampVolume(0), 0);
        assert.strictEqual(clampVolume(55), 55);
        assert.strictEqual(clampVolume('80'), 80);
        assert.strictEqual(clampVolume(54.6), 55, 'volume tidak dibulatkan');
        assert.strictEqual(clampVolume(180), 100, 'volume melebihi 100 tidak dipotong');
        assert.strictEqual(clampVolume(-20), 0, 'volume negatif tidak dipotong');
        assert.strictEqual(clampVolume('abc'), DEFAULT_OUTPUT_VOLUME);
        assert.strictEqual(clampVolume(null), DEFAULT_OUTPUT_VOLUME);
        assert.strictEqual(clampVolume(undefined), DEFAULT_OUTPUT_VOLUME);
    });

    await test('faktor volume sama dengan persen dibagi 100', () => {
        const { volumeFactor } = createVolumeHarness();
        assert.strictEqual(volumeFactor(0), 0);
        assert.strictEqual(volumeFactor(25), 0.25);
        assert.strictEqual(volumeFactor(100), 1);
        assert.strictEqual(volumeFactor(250), 1);
        assert.strictEqual(volumeFactor(-10), 0);
    });

    await test('slider volume keluaran ada di panel pengaturan', () => {
        const slider = /<input[^>]*id="outputVolume"[^>]*>/.exec(html);
        assert(slider, 'slider #outputVolume tidak ada');
        assert(/min="0"/.test(slider[0]) && /max="100"/.test(slider[0]), 'batas slider salah');
        assert(/value="100"/.test(slider[0]), 'nilai awal slider bukan 100');
        assert(html.includes('id="outputVolumeValue"'), 'label persen volume keluaran tidak ada');
        assert(/Volume keluaran/.test(html), 'label "Volume keluaran" tidak ada');
    });

    await test('volume keluaran berlaku untuk suara dari server', () => {
        const playSound = extractFunction(html, 'playSound');
        assert(
            /audio\.volume = volumeFactor\(outputVolume\)/.test(playSound),
            'suara server tidak memakai volume keluaran'
        );
        const apply = extractFunction(html, 'applyOutputVolume');
        assert(/audio\.volume = volumeFactor\(outputVolume\)/.test(apply), 'volume elemen audio tidak diatur');
    });

    await test('volume keluaran berlaku untuk suara TTS', () => {
        assert(
            /const volume = \(clamp\(voice\.volume, 0, 100, 100\) \/ 100\) \* outputFactor\(\)/.test(welcomeJs),
            'volume TTS tidak dikalikan volume keluaran'
        );
        assert(/audio\.volume = volume/.test(welcomeJs), 'TTS server tidak memakai volume keluaran');
        assert(/utter\.volume = volume/.test(welcomeJs), 'TTS browser tidak memakai volume keluaran');
        assert(/window\.BultokVolume\.get\(\)/.test(welcomeJs), 'welcome.js tidak membaca volume keluaran');
    });

    await test('volume keluaran disimpan dan dipulihkan', () => {
        assert(/bultok:output-volume/.test(html), 'kunci penyimpanan volume tidak ada');
        const read = extractFunction(html, 'readOutputVolume');
        assert(/localStorage\.getItem\(OUTPUT_VOLUME_KEY\)/.test(read), 'volume tersimpan tidak dibaca');
        const apply = extractFunction(html, 'applyOutputVolume');
        assert(/localStorage\.setItem\(OUTPUT_VOLUME_KEY/.test(apply), 'volume tidak disimpan');
        assert(
            /applyOutputVolume\(readOutputVolume\(\), \{ save: false \}\)/.test(html),
            'volume tersimpan tidak dipakai saat halaman dimuat'
        );
        assert(
            /getElementById\('outputVolume'\)\.addEventListener\('input'/.test(html),
            'slider tidak terhubung ke pengaturan volume'
        );
    });

    await test('volume keluaran dibagikan ke modul sambutan', () => {
        assert(/window\.BultokVolume = \{/.test(html), 'window.BultokVolume tidak disediakan');
        assert(/get: function \(\) \{\s*return volumeFactor\(outputVolume\);/.test(html), 'getter volume salah');
    });

    await test('halaman sambutan memakai berkas versi baru', () => {
        assert(/welcome\.js\?v=7/.test(html), 'welcome.js belum diganti versinya (cache OBS)');
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

run();
