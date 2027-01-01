const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GREETINGS = require('./greetings.json');
const { synthesizeEdge, synthesizeDrat } = require('./tts');

const DEFAULT_SETTINGS = {
    enabled: true,
    random: true,
    onRejoin: false,
    delay: 0,
    antiDuplicate: true,
    chat: true,
    voice: true,
    joinSound: true,
    overlayText: false,
    voiceEngine: 'browser',
    voiceGender: 'random',
    voiceName: '',
    volume: 100,
    rate: 1,
    pitch: 1,
    chatGapMs: 1200,
    maxQueue: 6
};

const MAX_HISTORY = 100;
const DUPLICATE_WINDOW_MS = 4000;
const MAX_DELAY_SECONDS = 60;
const MAX_QUEUE = 30;
const TTS_TIMEOUT_MS = 8000;
const TTS_MAX_CHARS = 190;
const TTS_MAX_FILES = 400;
const TTS_MAX_INFLIGHT = 3;
const SPEAK_TIMEOUT_MS = 25000;

const TTS_ENDPOINT = 'https://translate.google.com/translate_tts';
const TTS_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36',
    Referer: 'https://translate.google.com/'
};

const BOOLEAN_KEYS = ['enabled', 'random', 'onRejoin', 'antiDuplicate', 'chat', 'voice', 'joinSound', 'overlayText'];
const VOICE_ENGINES = ['browser', 'server'];
const VOICE_GENDERS = ['male', 'female', 'random'];

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return fallback;
    }
    return Math.min(Math.max(number, min), max);
}

function naturalOrder() {
    return GREETINGS.map((_, index) => index);
}

function shuffledOrder() {
    const order = naturalOrder();
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

// Nama yang dipanggil wajib nama tampilan (nickname), bukan username/handle
function displayName(user) {
    if (!user) {
        return '';
    }
    const candidates = [user.nickname, user.displayName, user.nickName];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim()) {
            return candidate.trim();
        }
    }
    return '';
}

function identityKey(user, name) {
    if (!user) {
        return name ? `name:${name.toLowerCase()}` : '';
    }
    const id = user.id !== undefined && user.id !== null && String(user.id) !== '' ? user.id : user.userId;
    if (id !== undefined && id !== null && String(id) !== '') {
        return `id:${id}`;
    }
    if (typeof user.uniqueId === 'string' && user.uniqueId.trim()) {
        return `uid:${user.uniqueId.trim().toLowerCase()}`;
    }
    return name ? `name:${name.toLowerCase()}` : '';
}

function renderGreeting(template, name) {
    return template.replace('{name}', name || 'kamu');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createWelcome(options = {}) {
    const dataDir = options.dataDir || path.join(__dirname, '..', 'data');
    const ttsDir = path.join(dataDir, 'tts');
    const stateFile = path.join(dataDir, 'welcome-state.json');
    const emit = typeof options.emit === 'function' ? options.emit : () => {};
    const log = typeof options.log === 'function' ? options.log : () => {};
    const sendChatToLive = typeof options.sendChat === 'function' ? options.sendChat : null;
    const synthesize = typeof options.synthesize === 'function' ? options.synthesize : null;
    const duplicateWindowMs = Number.isFinite(options.duplicateWindowMs)
        ? Math.max(Number(options.duplicateWindowMs), 0)
        : DUPLICATE_WINDOW_MS;

    let ttsBackend = 'idle';

    const state = {
        settings: { ...DEFAULT_SETTINGS },
        order: [],
        cursor: 0,
        history: [],
        greeted: {},
        accountTexts: {},
        stats: { messagesSent: 0, chatFailed: 0, audioOk: 0, audioFailed: 0, ttsFail: 0, rejoins: 0, dropped: 0 }
    };

    const pending = new Map();
    const queue = [];
    const speaking = new Map();
    let processing = false;
    let saveTimer = null;
    let ttsInflight = 0;
    let chatAvailable = false;

    function sanitizeSettings(raw) {
        const source = raw && typeof raw === 'object' ? raw : {};
        const settings = { ...DEFAULT_SETTINGS };
        for (const key of BOOLEAN_KEYS) {
            if (typeof source[key] === 'boolean') {
                settings[key] = source[key];
            }
        }
        settings.delay = Math.round(clampNumber(source.delay, 0, MAX_DELAY_SECONDS, DEFAULT_SETTINGS.delay));
        settings.volume = Math.round(clampNumber(source.volume, 0, 100, DEFAULT_SETTINGS.volume));
        settings.rate = clampNumber(source.rate, 0.5, 2, DEFAULT_SETTINGS.rate);
        settings.pitch = clampNumber(source.pitch, 0, 2, DEFAULT_SETTINGS.pitch);
        settings.chatGapMs = Math.round(clampNumber(source.chatGapMs, 0, 10000, DEFAULT_SETTINGS.chatGapMs));
        settings.maxQueue = Math.round(clampNumber(source.maxQueue, 1, MAX_QUEUE, DEFAULT_SETTINGS.maxQueue));
        if (VOICE_ENGINES.includes(source.voiceEngine)) {
            settings.voiceEngine = source.voiceEngine;
        }
        if (VOICE_GENDERS.includes(source.voiceGender)) {
            settings.voiceGender = source.voiceGender;
        }
        if (typeof source.voiceName === 'string') {
            settings.voiceName = source.voiceName.slice(0, 120);
        }
        return settings;
    }

    function isValidOrder(order) {
        if (!Array.isArray(order) || order.length !== GREETINGS.length) {
            return false;
        }
        const seen = new Set(order);
        if (seen.size !== GREETINGS.length) {
            return false;
        }
        return order.every((value) => Number.isInteger(value) && value >= 0 && value < GREETINGS.length);
    }

    function buildOrder() {
        return state.settings.random ? shuffledOrder() : naturalOrder();
    }

    function load() {
        try {
            const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            state.settings = sanitizeSettings(raw.settings);
            state.order = isValidOrder(raw.order) ? raw.order : buildOrder();
            state.cursor = Number.isInteger(raw.cursor) ? Math.min(Math.max(raw.cursor, 0), GREETINGS.length) : 0;
            state.history = Array.isArray(raw.history) ? raw.history.slice(0, MAX_HISTORY) : [];
            state.greeted = raw.greeted && typeof raw.greeted === 'object' ? raw.greeted : {};
            state.accountTexts = raw.accountTexts && typeof raw.accountTexts === 'object' ? raw.accountTexts : {};
            if (raw.stats && typeof raw.stats === 'object') {
                for (const key of Object.keys(state.stats)) {
                    state.stats[key] = Number(raw.stats[key]) || 0;
                }
            }
        } catch (err) {
            state.settings = { ...DEFAULT_SETTINGS };
            state.order = buildOrder();
            state.cursor = 0;
            state.history = [];
            state.greeted = {};
            state.accountTexts = {};
        }
    }

    function persistNow() {
        try {
            fs.mkdirSync(dataDir, { recursive: true });
            const payload = JSON.stringify({
                settings: state.settings,
                order: state.order,
                cursor: state.cursor,
                history: state.history,
                greeted: state.greeted,
                accountTexts: state.accountTexts,
                stats: state.stats
            });
            const tmp = `${stateFile}.tmp`;
            fs.writeFileSync(tmp, payload);
            fs.renameSync(tmp, stateFile);
        } catch (err) {
            log(`Gagal menyimpan status sambutan: ${err.message}`);
        }
    }

    function save() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(persistNow, 250);
        if (typeof saveTimer.unref === 'function') {
            saveTimer.unref();
        }
    }

    function settings() {
        return { ...state.settings };
    }

    function stats() {
        return {
            settings: { ...state.settings },
            used: state.cursor,
            total: GREETINGS.length,
            remaining: Math.max(GREETINGS.length - state.cursor, 0),
            greeted: Object.keys(state.greeted).length,
            messagesSent: state.stats.messagesSent,
            chatFailed: state.stats.chatFailed,
            audioOk: state.stats.audioOk,
            audioFailed: state.stats.audioFailed,
            ttsFail: state.stats.ttsFail,
            rejoins: state.stats.rejoins,
            dropped: state.stats.dropped,
            queueLength: queue.length,
            speaking: speaking.size,
            busy: processing,
            chatAvailable,
            ttsBackend,
            history: state.history.slice(0, 30)
        };
    }

    // Fisher-Yates shuffle bag: kalimat tidak berulang sampai seluruh pool habis
    function ensureBag() {
        if (state.cursor >= GREETINGS.length) {
            const previous = state.cursor > 0 ? state.order[state.cursor - 1] : -1;
            state.order = buildOrder();
            state.cursor = 0;
            if (state.order[0] === previous && GREETINGS.length > 1) {
                [state.order[0], state.order[1]] = [state.order[1], state.order[0]];
            }
            log('Semua kalimat sambutan sudah terpakai, daftar diacak ulang.');
        }
    }

    function drawIndexFor(key) {
        ensureBag();
        const seen = state.settings.antiDuplicate && state.accountTexts[key] ? new Set(state.accountTexts[key]) : null;
        if (seen && seen.size < GREETINGS.length) {
            for (let position = state.cursor; position < state.order.length; position++) {
                if (!seen.has(state.order[position])) {
                    if (position !== state.cursor) {
                        [state.order[state.cursor], state.order[position]] = [state.order[position], state.order[state.cursor]];
                    }
                    break;
                }
            }
        }
        const index = state.order[state.cursor];
        state.cursor += 1;
        return index;
    }

    function rememberForAccount(key, index) {
        if (!key) {
            return;
        }
        const list = state.accountTexts[key] || [];
        list.push(index);
        state.accountTexts[key] = list.slice(-GREETINGS.length);
    }

    function prunePending(now) {
        for (const [key, stamp] of pending) {
            if (now - stamp > duplicateWindowMs * 3) {
                pending.delete(key);
            }
        }
    }

    function pushHistory(entry) {
        state.history.unshift(entry);
        if (state.history.length > MAX_HISTORY) {
            state.history.length = MAX_HISTORY;
        }
    }

    function cachedAudio(file) {
        try {
            return fs.existsSync(file) && fs.statSync(file).size > 512;
        } catch (err) {
            return false;
        }
    }

    function writeAudio(file, buffer) {
        fs.mkdirSync(ttsDir, { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, buffer);
        fs.renameSync(tmp, file);
        pruneTts();
    }

    async function googleTts(clean) {
        const url = `${TTS_ENDPOINT}?ie=UTF-8&client=tw-ob&tl=id&q=${encodeURIComponent(clean)}`;
        const response = await fetch(url, {
            headers: TTS_HEADERS,
            signal: AbortSignal.timeout(TTS_TIMEOUT_MS)
        });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length < 512) {
            throw new Error('berkas suara kosong');
        }
        return buffer;
    }

    function providerOrder() {
        const forced = String(process.env.TTS_PROVIDER || '').trim().toLowerCase();
        const all = ['edge', 'drat', 'google'];
        return all.includes(forced) ? [forced] : all;
    }

    async function ttsFile(text, voice = {}) {
        const clean = text.slice(0, TTS_MAX_CHARS);
        const gender = VOICE_GENDERS.includes(voice.gender) ? voice.gender : 'random';
        const rate = clampNumber(voice.rate, 0.5, 2, 1);
        const pitch = clampNumber(voice.pitch, 0, 2, 1);
        const hash = crypto
            .createHash('sha1')
            .update(`${gender}|${rate}|${pitch}|${clean}`)
            .digest('hex');
        const cache = {
            edge: path.join(ttsDir, `${hash}.mp3`),
            drat: path.join(ttsDir, `${hash}-d.wav`),
            google: path.join(ttsDir, `${hash}-g.mp3`)
        };
        const order = providerOrder();
        for (const provider of order) {
            if (cachedAudio(cache[provider])) {
                ttsBackend = provider;
                return { file: cache[provider], natural: provider !== 'google' };
            }
        }
        if (ttsInflight >= TTS_MAX_INFLIGHT) {
            throw new Error('antrean suara penuh');
        }
        ttsInflight += 1;
        try {
            for (const provider of order) {
                try {
                    let result;
                    if (provider === 'edge') {
                        result = await synthesizeEdge(clean, { gender, rate, pitch });
                    } else if (provider === 'drat') {
                        result = await synthesizeDrat(clean, { gender });
                    } else {
                        result = { buffer: await googleTts(clean), ext: 'mp3' };
                    }
                    writeAudio(cache[provider], result.buffer);
                    ttsBackend = provider;
                    return { file: cache[provider], natural: provider !== 'google' };
                } catch (err) {
                    log(`TTS ${provider} gagal: ${err.message}`);
                }
            }
            throw new Error('semua mesin suara gagal');
        } finally {
            ttsInflight -= 1;
        }
    }

    function pruneTts() {
        try {
            const files = fs
                .readdirSync(ttsDir)
                .filter((name) => name.endsWith('.mp3') || name.endsWith('.wav'))
                .map((name) => {
                    const full = path.join(ttsDir, name);
                    return { full, time: fs.statSync(full).mtimeMs };
                })
                .sort((a, b) => b.time - a.time);
            files.slice(TTS_MAX_FILES).forEach((item) => {
                try {
                    fs.unlinkSync(item.full);
                } catch (err) {
                    /* berkas mungkin sedang dipakai */
                }
            });
        } catch (err) {
            /* folder belum ada */
        }
    }

    async function speak(text) {
        const voice = {
            engine: state.settings.voiceEngine,
            gender: state.settings.voiceGender,
            name: state.settings.voiceName,
            volume: state.settings.volume,
            rate: state.settings.rate,
            pitch: state.settings.pitch
        };
        const id = crypto.randomBytes(6).toString('hex');

        if (voice.engine === 'server') {
            try {
                const result = synthesize ? await synthesize(text) : await ttsFile(text, voice);
                const audio = typeof result === 'string' ? { file: result, natural: false } : result;
                voice.url = `/tts/${path.basename(audio.file)}`;
                voice.natural = Boolean(audio.natural);
            } catch (err) {
                state.stats.ttsFail += 1;
                log(`TTS server gagal (${err.message}), memakai suara browser.`);
                voice.engine = 'browser';
            }
        }

        emit({ type: 'speak', id, text, voice });
        const timer = setTimeout(() => {
            if (speaking.delete(id)) {
                state.stats.audioFailed += 1;
                save();
            }
        }, SPEAK_TIMEOUT_MS);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        speaking.set(id, timer);
        return id;
    }

    function finishSpeaking(id, ok) {
        const timer = speaking.get(id);
        if (!timer) {
            return false;
        }
        clearTimeout(timer);
        speaking.delete(id);
        if (ok) {
            state.stats.audioOk += 1;
        } else {
            state.stats.audioFailed += 1;
        }
        save();
        emit({ type: 'welcome-state', ...stats() });
        return true;
    }

    async function sendChatMessage(text) {
        if (!state.settings.chat || !sendChatToLive) {
            return false;
        }
        try {
            await sendChatToLive(text);
            state.stats.messagesSent += 1;
            return true;
        } catch (err) {
            state.stats.chatFailed += 1;
            log(`Kirim chat gagal: ${err.message}`);
            return false;
        }
    }

    async function deliver(job) {
        const index = drawIndexFor(job.key);
        const text = renderGreeting(GREETINGS[index], job.name);
        rememberForAccount(job.key, index);

        const chatOk = await sendChatMessage(text);

        pushHistory({ name: job.name || '', text, at: Date.now(), chat: chatOk, voice: state.settings.voice });
        save();

        if (state.settings.overlayText) {
            emit({ type: 'greeting', name: job.name, text });
        }

        if (state.settings.voice) {
            try {
                await speak(text);
            } catch (err) {
                state.stats.audioFailed += 1;
                log(`Suara sambutan gagal: ${err.message}`);
            }
        }

        log(`Sambutan untuk ${job.name || 'tanpa nama'}: ${text}`);
        emit({ type: 'welcome-state', ...stats() });
        return { text, chatOk };
    }

    async function processQueue() {
        if (processing) {
            return;
        }
        processing = true;
        let first = true;
        while (queue.length > 0) {
            const job = queue.shift();
            if (first && state.settings.delay > 0) {
                await sleep(state.settings.delay * 1000);
            }
            first = false;
            try {
                await deliver(job);
            } catch (err) {
                log(`Sambutan gagal diproses: ${err.message}`);
            }
            if (queue.length > 0 && state.settings.chatGapMs > 0) {
                await sleep(state.settings.chatGapMs);
            }
        }
        processing = false;
        emit({ type: 'welcome-state', ...stats() });
    }

    function greet(user) {
        if (!state.settings.enabled) {
            return { greeted: false, reason: 'nonaktif' };
        }
        const name = displayName(user);
        const key = identityKey(user, name);
        if (!key) {
            return { greeted: false, reason: 'tanpa identitas' };
        }
        const now = Date.now();
        prunePending(now);
        const lastSeen = pending.get(key);
        if (lastSeen !== undefined && now - lastSeen < duplicateWindowMs) {
            return { greeted: false, reason: 'duplikat' };
        }
        pending.set(key, now);

        const previous = state.greeted[key];
        if (previous && !state.settings.onRejoin) {
            return { greeted: false, reason: 'sudah pernah disapa' };
        }
        if (previous && state.settings.onRejoin) {
            state.stats.rejoins += 1;
        }
        if (queue.length >= state.settings.maxQueue) {
            state.stats.dropped += 1;
            save();
            return { greeted: false, reason: 'antrean penuh' };
        }

        state.greeted[key] = { name: name || key, at: now, count: (previous ? previous.count : 0) + 1 };
        queue.push({ key, name, at: now });
        save();
        processQueue();
        return { greeted: true, queued: true, name, position: queue.length };
    }

    function preview(options = {}) {
        const used = new Set(state.order.slice(0, state.cursor));
        const unused = naturalOrder().filter((index) => !used.has(index));
        const pool = unused.length > 0 ? unused : naturalOrder();
        const index = pool[Math.floor(Math.random() * pool.length)];
        const target = String(options.name || '').trim() || 'Budi';
        const text = renderGreeting(GREETINGS[index], target);
        emit({ type: 'greeting', name: target, text });
        if (state.settings.voice) {
            speak(text).catch((err) => log(`Pratinjau suara gagal: ${err.message}`));
        }
        return { text, name: target };
    }

    function testVoice(gender) {
        const voice = {
            engine: state.settings.voiceEngine,
            gender: VOICE_GENDERS.includes(gender) ? gender : state.settings.voiceGender,
            name: state.settings.voiceName,
            volume: state.settings.volume,
            rate: state.settings.rate,
            pitch: state.settings.pitch
        };
        const text = 'Halo semuanya, selamat datang di live ini!';
        const id = crypto.randomBytes(6).toString('hex');

        if (voice.engine === 'server') {
            ttsFile(text, voice)
                .then((result) => {
                    voice.url = `/tts/${path.basename(result.file)}`;
                    voice.natural = Boolean(result.natural);
                    emit({ type: 'speak', id, text, voice });
                })
                .catch((err) => {
                    state.stats.ttsFail += 1;
                    voice.engine = 'browser';
                    emit({ type: 'speak', id, text, voice });
                    log(`TTS server gagal: ${err.message}`);
                });
            return { id, text, gender: voice.gender };
        }

        emit({ type: 'speak', id, text, voice });
        return { id, text, gender: voice.gender };
    }

    function stopVoice() {
        emit({ type: 'stop-speak' });
        for (const timer of speaking.values()) {
            clearTimeout(timer);
        }
        speaking.clear();
        return true;
    }

    function setChatAvailable(value) {
        chatAvailable = Boolean(value);
    }

    function resetPool() {
        state.order = buildOrder();
        state.cursor = 0;
        state.greeted = {};
        state.accountTexts = {};
        pending.clear();
        save();
        log('Daftar kalimat sambutan diatur ulang.');
        return stats();
    }

    function resetStats() {
        for (const key of Object.keys(state.stats)) {
            state.stats[key] = 0;
        }
        save();
        return stats();
    }

    function updateSettings(patch) {
        const before = state.settings.random;
        state.settings = sanitizeSettings({ ...state.settings, ...(patch || {}) });
        if (before !== state.settings.random) {
            state.order = buildOrder();
            state.cursor = 0;
        }
        save();
        return stats();
    }

    load();
    if (!isValidOrder(state.order)) {
        state.order = buildOrder();
        state.cursor = 0;
    }

    return {
        greet,
        preview,
        testVoice,
        stopVoice,
        finishSpeaking,
        setChatAvailable,
        resetPool,
        resetStats,
        updateSettings,
        stats,
        settings,
        displayName,
        renderGreeting,
        total: GREETINGS.length,
        _internals: { state, queue, ttsFile, isValidOrder, buildOrder }
    };
}

module.exports = { createWelcome, GREETINGS, DEFAULT_SETTINGS, displayName, renderGreeting };
