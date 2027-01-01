/* Mesin suara server:
 *  - edge: Microsoft Edge TTS (@andresaya/edge-tts) — Ardi (pria) & Gadis (wanita).
 *  - drat: TTS-Indonesia-Gratis (drat) — Wibowo/Ardi (pria), Gadis (wanita), offline.
 *  - google: translate.google.com/translate_tts — satu suara, cadangan terakhir.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE_VOICES = {
    male: 'id-ID-ArdiNeural',
    female: 'id-ID-GadisNeural'
};
const DRAT_SPEAKERS = {
    male: ['wibowo', 'ardi'],
    female: ['gadis'],
    random: ['wibowo', 'ardi', 'gadis']
};
const EDGE_TIMEOUT_MS = 15000;
const DRAT_TIMEOUT_MS = 120000;
const MIN_AUDIO_BYTES = 512;

let client = null;
let clientChecked = false;

function edgeClient() {
    if (!clientChecked) {
        clientChecked = true;
        try {
            const { EdgeTTS } = require('@andresaya/edge-tts');
            client = new EdgeTTS({ timeout: EDGE_TIMEOUT_MS });
        } catch (err) {
            client = null;
        }
    }
    return client;
}

function pickVoice(gender) {
    if (gender === 'male') {
        return EDGE_VOICES.male;
    }
    if (gender === 'female') {
        return EDGE_VOICES.female;
    }
    return Math.random() < 0.5 ? EDGE_VOICES.male : EDGE_VOICES.female;
}

function pickDratSpeaker(gender) {
    const list = DRAT_SPEAKERS[gender] || DRAT_SPEAKERS.random;
    return list[Math.floor(Math.random() * list.length)];
}

function rateToEdge(rate) {
    const percent = Math.round((Number(rate) - 1) * 100);
    const value = Number.isFinite(percent) ? Math.min(Math.max(percent, -50), 100) : 0;
    return `${value >= 0 ? '+' : ''}${value}%`;
}

function pitchToEdge(pitch) {
    const hz = Math.round((Number(pitch) - 1) * 40);
    const value = Number.isFinite(hz) ? Math.min(Math.max(hz, -100), 100) : 0;
    return `${value >= 0 ? '+' : ''}${value}Hz`;
}

async function synthesizeEdge(text, options = {}) {
    const tts = edgeClient();
    if (!tts) {
        throw new Error('paket @andresaya/edge-tts tidak terpasang');
    }
    const voice = pickVoice(options.gender);
    const result = await tts.generate(text, voice, {
        rate: rateToEdge(options.rate),
        pitch: pitchToEdge(options.pitch)
    });
    const buffer = result && result.audio ? Buffer.from(result.audio) : null;
    if (!buffer || buffer.length < MIN_AUDIO_BYTES) {
        throw new Error('audio Edge kosong');
    }
    return { buffer, ext: 'mp3', voice };
}

let dratCmd = null;
let dratChecked = false;

function dratCommand() {
    if (dratChecked) {
        return dratCmd;
    }
    dratChecked = true;
    const candidates = [process.env.TTS_DRAT_CMD, path.join(os.homedir(), 'env', 'bin', 'tts_drat')];
    for (const candidate of candidates) {
        if (!candidate) {
            continue;
        }
        try {
            fs.accessSync(candidate, fs.constants.X_OK);
            dratCmd = candidate;
            return dratCmd;
        } catch (err) {
            /* coba kandidat berikutnya */
        }
    }
    dratCmd = process.env.TTS_DRAT_CMD || 'tts_drat';
    return dratCmd;
}

function dratAvailable() {
    const cmd = dratCommand();
    if (!cmd) {
        return false;
    }
    if (cmd === 'tts_drat') {
        return true;
    }
    try {
        fs.accessSync(cmd, fs.constants.X_OK);
        return true;
    } catch (err) {
        return false;
    }
}

async function synthesizeDrat(text, options = {}) {
    const cmd = dratCommand();
    const speaker = pickDratSpeaker(options.gender);
    const out = path.join(os.tmpdir(), `bultok-drat-${process.pid}-${Date.now()}.wav`);
    try {
        await new Promise((resolve, reject) => {
            execFile(cmd, ['--text', text, '--speaker', speaker, '--output-file', out], {
                timeout: DRAT_TIMEOUT_MS
            }, (err) => {
                // tts_drat memutar hasilnya lewat simpleaudio; gagal memutar tidak
                // membatalkan berkas keluaran, jadi cukup periksa berkasnya.
                if (err && err.code === 'ENOENT') {
                    dratCmd = null;
                    reject(new Error('perintah tts_drat tidak ditemukan'));
                    return;
                }
                resolve();
            });
        });
        const buffer = fs.readFileSync(out);
        if (buffer.length < MIN_AUDIO_BYTES) {
            throw new Error('audio drat kosong');
        }
        return { buffer, ext: 'wav', voice: speaker };
    } finally {
        fs.rm(out, { force: true }, () => {});
    }
}

module.exports = {
    synthesizeEdge,
    synthesizeDrat,
    dratAvailable,
    pickVoice,
    pickDratSpeaker,
    rateToEdge,
    pitchToEdge,
    EDGE_VOICES,
    DRAT_SPEAKERS
};
