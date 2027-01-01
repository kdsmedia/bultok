const assert = require('assert');
const {
    pickVoice,
    pickDratSpeaker,
    rateToEdge,
    pitchToEdge,
    dratAvailable,
    EDGE_VOICES,
    DRAT_SPEAKERS
} = require('../lib/tts');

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

console.log('Uji mesin suara Edge TTS\n');

test('pria memakai suara Ardi', () => {
    assert.strictEqual(pickVoice('male'), 'id-ID-ArdiNeural');
});

test('wanita memakai suara Gadis', () => {
    assert.strictEqual(pickVoice('female'), 'id-ID-GadisNeural');
});

test('gender acak tetap memilih salah satu suara Indonesia', () => {
    for (let i = 0; i < 20; i += 1) {
        assert.ok(Object.values(EDGE_VOICES).includes(pickVoice('random')));
    }
});

test('kecepatan 1 = 0%', () => {
    assert.strictEqual(rateToEdge(1), '+0%');
});

test('kecepatan 1.1 = +10%', () => {
    assert.strictEqual(rateToEdge(1.1), '+10%');
});

test('kecepatan 0.8 = -20%', () => {
    assert.strictEqual(rateToEdge(0.8), '-20%');
});

test('kecepatan ekstrem dibatasi -50%..+100%', () => {
    assert.strictEqual(rateToEdge(0.1), '-50%');
    assert.strictEqual(rateToEdge(5), '+100%');
});

test('kecepatan tidak valid dianggap normal', () => {
    assert.strictEqual(rateToEdge('abc'), '+0%');
});

test('nada 1 = 0Hz', () => {
    assert.strictEqual(pitchToEdge(1), '+0Hz');
});

test('nada 1.3 = +12Hz', () => {
    assert.strictEqual(pitchToEdge(1.3), '+12Hz');
});

test('nada 0.5 = -20Hz', () => {
    assert.strictEqual(pitchToEdge(0.5), '-20Hz');
});

test('nada ekstrem dibatasi -100Hz..+100Hz', () => {
    assert.strictEqual(pitchToEdge(0), '-40Hz');
    assert.strictEqual(pitchToEdge(9), '+100Hz');
});

test('pria lokal hanya memakai Wibowo atau Ardi', () => {
    for (let i = 0; i < 20; i += 1) {
        assert.ok(['wibowo', 'ardi'].includes(pickDratSpeaker('male')));
    }
});

test('wanita lokal memakai Gadis', () => {
    assert.strictEqual(pickDratSpeaker('female'), 'gadis');
});

test('gender acak memakai salah satu pembicara lokal', () => {
    for (let i = 0; i < 20; i += 1) {
        assert.ok(DRAT_SPEAKERS.random.includes(pickDratSpeaker('random')));
    }
});

test('dratAvailable selalu berupa boolean', () => {
    assert.strictEqual(typeof dratAvailable(), 'boolean');
});

console.log(`\n${passed} lulus, ${failed} gagal\n`);
process.exit(failed === 0 ? 0 : 1);
