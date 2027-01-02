const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const WebSocket = require('ws');
const { TikTokLiveConnection } = require('tiktok-live-connector');
const { createWelcome } = require('./lib/welcome');
const { userInfo } = require('./lib/user-info');
const sidAuth = require('./lib/auth');
const sidDb = require('./lib/db');
const sidSubscription = require('./lib/subscription');
const sidConfig = require('./lib/config');
const { router: sidApi } = require('./lib/api');

const app = express();
// Dijalankan di belakang proxy runtime (HTTPS -> HTTP), jadi protokol dan IP
// asli diambil dari header proxy.
app.set('trust proxy', 1);
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, maxPayload: 1024 * 1024 });

const SOUNDS_DIR = path.join(__dirname, 'public', 'sounds');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const TTS_DIR = path.join(DATA_DIR, 'tts');
const USERNAME_PATTERN = /^@?[a-zA-Z0-9._]{1,24}$/;
const MAX_PHOTOS_PER_LIKE = 20;
const GIFT_SETTLE_MS = 2500;
const pendingGifts = new Map();
const MAX_QUEUED_SOUNDS = 10;
const SOUND_FALLBACK_MS = 15000;
const HEARTBEAT_MS = 30000;

// Pemetaan komentar ke file suara; hanya file yang benar-benar ada yang dipakai
// Nilai hadiah (diamond) -> tingkat bingkai VIP 1..5
const GIFT_TIERS = [
    { min: 1000, tier: 5 },
    { min: 200, tier: 4 },
    { min: 50, tier: 3 },
    { min: 10, tier: 2 },
    { min: 0, tier: 1 }
];

const SOUND_ALIASES = {
    m: '1.mp3',
    '5': 'ahh.mp3',
    assalamualaikum: 'salam.mp3',
    halo: 'hallo.mp3'
};

function listSounds() {
    try {
        return new Map(fs.readdirSync(SOUNDS_DIR).map((file) => [file.toLowerCase(), file]));
    } catch (err) {
        console.error('Folder suara tidak terbaca:', err.message);
        return new Map();
    }
}

const availableSounds = listSounds();

function resolveSound(fileName) {
    return availableSounds.get(fileName.toLowerCase()) || null;
}

function giftTier(diamonds) {
    const match = GIFT_TIERS.find((item) => diamonds >= item.min);
    return match ? match.tier : 1;
}

function soundPath(fileName) {
    const file = resolveSound(fileName);
    return file ? `sounds/${file}` : null;
}

function buildSoundMapping() {
    const mapping = {};
    for (let i = 1; i <= 20; i++) {
        const file = resolveSound(`${i}.mp3`);
        if (file) {
            mapping[String(i)] = `sounds/${file}`;
        }
    }
    Object.entries(SOUND_ALIASES).forEach(([comment, fileName]) => {
        const file = resolveSound(fileName);
        if (file) {
            mapping[comment] = `sounds/${file}`;
        }
    });
    return mapping;
}

const soundMapping = buildSoundMapping();

let tiktokLiveConnection = null;   // instance connector yang sedang dipakai
let connectionUsername = null;     // username pemilik instance di atas
let liveUsername = null;           // username yang benar-benar tersambung
let desiredUsername = null;        // target yang bertahan walau koneksi putus
let liveStatus = 'idle';
let reconnectAttempts = 0;
let reconnectTimer = null;
let reconnectInFlight = false;
let openTask = null;
let connectFailures = 0;
let clientGraceTimer = null;

// Angka bisa ditimpa lewat env supaya pengujian tidak perlu menunggu lama.
function envMs(name, fallback) {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const RECONNECT_START_MS = envMs('BULTOK_RECONNECT_START_MS', 1000);
const RECONNECT_MAX_MS = envMs('BULTOK_RECONNECT_MAX_MS', 15000);
const CONNECT_TIMEOUT_MS = envMs('BULTOK_CONNECT_TIMEOUT_MS', 30000);
// Tab dasbor bisa reload, HP terkunci, atau jaringan berkedip. Selama tenggang
// ini koneksi TikTok dibiarkan hidup supaya tidak menyambung ulang dari nol.
const CLIENT_GRACE_MS = envMs('BULTOK_CLIENT_GRACE_MS', 5 * 60 * 1000);
// Connector 2.x memutus socket yang hening 35 detik, sehingga live yang sepi
// terputus lalu menyambung ulang terus. Dinaikkan seperti perilaku versi 1.x.
const WS_INACTIVITY_TIMEOUT_MS = envMs('BULTOK_WS_INACTIVITY_MS', 180000);
const WS_PING_INTERVAL_MS = envMs('BULTOK_WS_PING_MS', 10000);
const SIGN_API_KEY = String(process.env.TIKTOK_SIGN_API_KEY || '').trim();
// Layanan tanda tangan Euler Stream membatasi permintaan tanpa kunci API.
// Saat terkena batas, sambung ulang diberi jeda jauh lebih panjang.
const RATE_LIMIT_PAUSE_MS = envMs('BULTOK_RATE_LIMIT_PAUSE_MS', 60000);
let signRateLimitedUntil = 0;

// Antrean suara: satu suara diputar bergantian agar tidak saling menimpa
const soundQueue = [];
let currentSound = null;
let soundSeq = 0;
let soundTimeout = null;

function send(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
    }
}

function broadcast(payload) {
    const message = JSON.stringify(payload);
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(message);
        }
    });
}

function playSound(fileName) {
    const filePath = soundPath(fileName);
    if (!filePath) {
        return;
    }
    if (soundQueue.length >= MAX_QUEUED_SOUNDS) {
        return;
    }
    soundQueue.push(filePath);
    playNextSound();
}

function playNextSound() {
    if (currentSound || soundQueue.length === 0) {
        return;
    }
    currentSound = { id: ++soundSeq, path: soundQueue.shift() };
    broadcast({ type: 'play-sound', sound: currentSound.path, soundId: currentSound.id });
    // Jaring pengaman bila klien tidak pernah melapor selesai
    soundTimeout = setTimeout(() => finishSound(currentSound && currentSound.id), SOUND_FALLBACK_MS);
}

function finishSound(soundId) {
    if (!currentSound || (soundId !== undefined && soundId !== currentSound.id)) {
        return;
    }
    clearTimeout(soundTimeout);
    soundTimeout = null;
    currentSound = null;
    playNextSound();
}

async function sendChatToLive(text) {
    if (!tiktokLiveConnection) {
        throw new Error('Live chat belum terhubung');
    }
    await tiktokLiveConnection.sendMessage(text);
}

const welcome = createWelcome({
    dataDir: DATA_DIR,
    sendChat: sendChatToLive,
    emit: (payload) => broadcast(payload),
    log: (message) => console.log(`[sambutan] ${message}`)
});

function welcomeState() {
    return { type: 'welcome-state', ...welcome.stats() };
}

function stopAllSounds() {
    soundQueue.length = 0;
    clearTimeout(soundTimeout);
    soundTimeout = null;
    currentSound = null;
    broadcast({ type: 'stop-sound' });
}

function sendPhoto(type, user) {
    const info = userInfo(user);
    broadcast({
        type,
        profilePictureUrl: info.profilePictureUrl,
        userName: info.displayName || info.uniqueId
    });
    return info;
}

function handleMemberJoin(data) {
    const info = sendPhoto('floating-photo', data.user);
    console.log(`${info.uniqueId} joined the stream!`);

    let greeted = { greeted: false };
    try {
        greeted = welcome.greet(data.user);
    } catch (err) {
        console.error('Sambutan gagal:', err && err.message);
    }

    if (greeted.greeted) {
        console.log(`Sambutan untuk ${greeted.name || 'tanpa nama'} masuk antrean.`);
    }
    const settings = welcome.settings();
    const voiceGreeting = Boolean(greeted.greeted && settings.voice);
    if (settings.joinSound && !voiceGreeting) {
        playSound('hallo.mp3');
    }
}

function showGiftFrame(info, giftName, count, diamonds, tier) {
    console.log(`${info.uniqueId} has sent gift ${giftName} x${count} (${diamonds} diamond, bingkai VIP ${tier})`);
    broadcast({
        type: 'big-photo',
        profilePictureUrl: info.profilePictureUrl,
        userName: info.uniqueId,
        giftName,
        giftCount: count,
        giftValue: diamonds,
        giftTier: tier
    });
    playSound('winner.mp3');
}

function handleGift(data) {
    const info = userInfo(data.user);
    const gift = data.gift || {};
    const giftName = gift.name || data.giftId || 'gift';
    const count = Number(data.repeatCount) || 1;
    const diamonds = (Number(gift.diamondCount) || 0) * count;
    const tier = giftTier(diamonds);
    const key = `${info.uniqueId}:${data.giftId ?? giftName}`;

    const pending = pendingGifts.get(key);
    if (pending) {
        clearTimeout(pending);
        pendingGifts.delete(key);
    }

    // TikTok tidak selalu mengirim repeatEnd; kalau tidak datang, hadiah terakhir
    // tetap ditampilkan setelah jeda supaya foto pengirim muncul
    if (!data.repeatEnd && gift.streakable !== false) {
        pendingGifts.set(key, setTimeout(() => {
            pendingGifts.delete(key);
            showGiftFrame(info, giftName, count, diamonds, tier);
        }, GIFT_SETTLE_MS));
        console.log(`${info.uniqueId} is sending gift ${giftName} x${count}`);
        return;
    }

    showGiftFrame(info, giftName, count, diamonds, tier);
}

function handleLike(data) {
    const info = userInfo(data.user);
    const likeCount = Number(data.likeCount) || 0;
    console.log(`${info.uniqueId} sent ${likeCount} likes`);

    // Dibatasi agar like yang membanjir tidak membuat ribuan timer sekaligus
    const photoCount = Math.min(likeCount, MAX_PHOTOS_PER_LIKE);
    for (let i = 0; i < photoCount; i++) {
        setTimeout(() => {
            broadcast({ type: 'floating-photo', profilePictureUrl: info.profilePictureUrl, userName: info.uniqueId });
        }, i * 300);
    }
}

function handleShare(data) {
    const info = sendPhoto('floating-photo', data.user);
    console.log(`${info.uniqueId} shared the stream!`);
    playSound('kentut.mp3');
}

function handleEnvelope(data) {
    console.log('Envelope received');
    playSound('anjay.mp3');
}

function handleChat(data) {
    const info = userInfo(data.user);
    const comment = String(data.comment || '').trim();
    console.log(`${info.uniqueId} writes: ${comment}`);
    broadcast({ type: 'chat', userName: info.uniqueId, comment });

    const soundFile = soundMapping[comment];
    if (soundFile) {
        playSound(path.basename(soundFile));
    }
    if (comment.toLowerCase() === 'ganti') {
        stopAllSounds();
    }
}

function createLiveConnection(username) {
    const options = {
        fetchRoomInfoOnConnect: true,
        processInitialData: true,
        wsConfigOverrides: {
            DEFAULT_WS_INACTIVITY_TIMEOUT: WS_INACTIVITY_TIMEOUT_MS,
            DEFAULT_WS_PING_INTERVAL: WS_PING_INTERVAL_MS
        }
    };
    if (SIGN_API_KEY) {
        options.apiKey = SIGN_API_KEY;
    }
    return new TikTokLiveConnection(username, options);
}

function registerHandlers(connection) {
    connection.on('connected', (state) => console.log(`Hurray! Connected! roomId ${state.roomId}`));
    connection.on('disconnected', () => {
        if (connection !== tiktokLiveConnection) {
            return;
        }
        console.log('Disconnected :(');
        // Instance sengaja disimpan: sambung ulang memakai sesi yang sama.
        liveUsername = null;
        welcome.setChatAvailable(false);
        scheduleReconnect('koneksi terputus');
    });
    // Galat tidak langsung memicu sambung ulang: socket yang benar-benar mati
    // selalu diikuti 'disconnected', jadi tidak ada dua sambungan berjalan.
    connection.on('error', (err) => {
        console.error('TikTok connection error:', (err && err.message) || err);
    });
    connection.on('streamEnd', () => {
        console.log('Stream ended');
        disconnectLive({ forget: true });
        setLiveStatus('ended', { message: 'Live sudah berakhir.' });
    });
    connection.on('member', handleMemberJoin);
    connection.on('gift', handleGift);
    connection.on('like', handleLike);
    connection.on('share', handleShare);
    connection.on('envelope', handleEnvelope);
    connection.on('chat', handleChat);
    connection.on('roomUser', (data) => {
        broadcast({ type: 'roomUser', viewerCount: Number(data.total) || 0 });
    });
}

function setLiveStatus(state, extra = {}) {
    liveStatus = state;
    broadcast({ type: 'status', state, username: liveUsername || desiredUsername, ...extra });
}

function clearReconnect() {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    reconnectAttempts = 0;
}

// Melepas instance aktif tanpa menyentuh target (desiredUsername), sehingga
// sambung ulang tetap tahu harus ke mana.
function dropLiveConnection(options = {}) {
    const connection = tiktokLiveConnection;
    tiktokLiveConnection = null;
    connectionUsername = null;
    liveUsername = null;
    welcome.setChatAvailable(false);
    if (connection && !options.closed) {
        Promise.resolve()
            .then(() => connection.disconnect())
            .catch((err) => console.error('Gagal memutus koneksi lama:', err && err.message));
    }
}

function disconnectLive(options = {}) {
    if (options.forget) {
        desiredUsername = null;
        clearReconnect();
    }
    const hadConnection = Boolean(tiktokLiveConnection);
    dropLiveConnection();
    if (options.forget && (hadConnection || options.forceStatus)) {
        setLiveStatus('idle');
    }
}

function isRateLimitError(err) {
    if (!err) {
        return false;
    }
    return err.name === 'SignatureRateLimitError'
        || /rate limit|too many connections/i.test(String(err.message || ''));
}

function signRateLimitActive() {
    return signRateLimitedUntil > Date.now();
}

function reconnectMessage(attempt) {
    if (signRateLimitActive()) {
        const seconds = Math.ceil((signRateLimitedUntil - Date.now()) / 1000);
        return `Layanan tanda tangan TikTok membatasi permintaan. Menyambung ulang dalam ${seconds} detik. `
            + 'Pasang TIKTOK_SIGN_API_KEY di server untuk kuota lebih besar.';
    }
    if (attempt >= 10) {
        return `Menyambung ulang otomatis (percobaan ${attempt}). Pastikan @${desiredUsername} masih live.`;
    }
    return `Menyambung ulang otomatis (percobaan ${attempt})`;
}

// Tidak pernah menyerah: selama target masih diinginkan, sambung ulang terus
// dengan jeda pendek (maksimal RECONNECT_MAX_MS) supaya overlay cepat pulih.
function scheduleReconnect(reason) {
    if (!desiredUsername || reconnectTimer || reconnectInFlight) {
        return;
    }
    reconnectAttempts += 1;
    const base = Math.min(RECONNECT_START_MS * 2 ** (reconnectAttempts - 1), RECONNECT_MAX_MS);
    const limitedFor = signRateLimitedUntil - Date.now();
    const delay = limitedFor > 0
        ? Math.round(limitedFor)
        : Math.max(50, Math.round(base * (0.85 + Math.random() * 0.3)));
    console.log(
        `Menyambung ulang @${desiredUsername} dalam ${(delay / 1000).toFixed(1)} detik ` +
        `(percobaan ${reconnectAttempts}) — ${reason}`
    );
    setLiveStatus('reconnecting', {
        attempt: reconnectAttempts,
        message: reconnectMessage(reconnectAttempts)
    });
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        attemptReconnect();
    }, delay);
}

async function attemptReconnect() {
    if (!desiredUsername || reconnectInFlight) {
        return;
    }
    const target = desiredUsername;
    reconnectInFlight = true;
    let failure = null;
    try {
        await openLiveConnection(target, { reconnecting: true });
    } catch (err) {
        failure = err;
    } finally {
        reconnectInFlight = false;
    }
    if (!failure) {
        return;
    }
    console.error('Sambung ulang gagal:', (failure && failure.message) || failure);
    liveUsername = null;
    welcome.setChatAvailable(false);
    noteRateLimit(failure);
    if (failure && failure.name === 'UserOfflineError') {
        // Live belum berjalan: instance masih sehat, cukup tunggu.
        console.log('Live belum berjalan; menunggu lalu mencoba lagi.');
        scheduleReconnect('live belum berjalan');
        return;
    }
    connectFailures += 1;
    if (connectFailures >= 3) {
        // Gagal terus: mulai dari sesi TikTok yang bersih.
        connectFailures = 0;
        dropLiveConnection({ closed: true });
    }
    scheduleReconnect('sambung ulang gagal');
}

function noteRateLimit(err) {
    if (!isRateLimitError(err)) {
        return;
    }
    const retryAfter = Number(err.retryAfter) || 0;
    const pause = Math.max(RATE_LIMIT_PAUSE_MS, retryAfter);
    signRateLimitedUntil = Date.now() + pause;
    console.warn(
        `Layanan tanda tangan TikTok membatasi permintaan. Jeda ${Math.round(pause / 1000)} detik. ` +
        (SIGN_API_KEY
            ? 'Kuota kunci API TIKTOK_SIGN_API_KEY sudah terpakai.'
            : 'Pasang TIKTOK_SIGN_API_KEY untuk kuota lebih besar.')
    );
}

function connectWithTimeout(connection) {
    let timer = null;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            const err = new Error(`TikTok tidak menjawab dalam ${Math.round(CONNECT_TIMEOUT_MS / 1000)} detik.`);
            err.bultokTimeout = true;
            reject(err);
        }, CONNECT_TIMEOUT_MS);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
    });
    return Promise.race([connection.connect(), timeout]).finally(() => clearTimeout(timer));
}

// Satu instance dipakai ulang untuk streamer yang sama: cookie, perangkat, dan
// sesi TikTok tetap, sehingga sambung ulang lebih cepat dan tidak mudah
// dianggap bot. Instance baru dibuat saat streamer berganti atau koneksi rusak.
function liveConnectionFor(username) {
    if (!tiktokLiveConnection || connectionUsername !== username) {
        dropLiveConnection({ closed: true });
        const connection = createLiveConnection(username);
        tiktokLiveConnection = connection;
        connectionUsername = username;
        registerHandlers(connection);
    }
    return tiktokLiveConnection;
}

function openLiveConnection(username, options = {}) {
    const run = (openTask || Promise.resolve())
        .catch(() => {})
        .then(() => doOpenLiveConnection(username, options));
    openTask = run;
    run.finally(() => {
        if (openTask === run) {
            openTask = null;
        }
    }).catch(() => {});
    return run;
}

async function doOpenLiveConnection(username, options = {}) {
    const reconnecting = Boolean(options.reconnecting);
    if (liveUsername && liveUsername !== username) {
        dropLiveConnection();
    }
    liveUsername = username;
    if (reconnecting) {
        setLiveStatus('reconnecting', {
            attempt: reconnectAttempts || 1,
            message: reconnectMessage(reconnectAttempts || 1)
        });
    } else {
        setLiveStatus('connecting');
    }
    console.log(`Menyambung ke TikTok @${username}${reconnecting ? ` (percobaan ${reconnectAttempts})` : ''}`);

    let connection = liveConnectionFor(username);
    let state;
    try {
        state = await connectWithTimeout(connection);
    } catch (err) {
        if (err && err.bultokTimeout) {
            dropLiveConnection();
            throw err;
        }
        if (err && (err.name === 'AlreadyConnectingError' || err.name === 'AlreadyConnectedError')) {
            // Instance lama masih menggantung; buang lalu pakai yang baru sekali.
            dropLiveConnection();
            connection = liveConnectionFor(username);
            state = await connectWithTimeout(connection);
        } else {
            throw err;
        }
    }
    console.log(`Tersambung ke roomId ${state.roomId}`);
    welcome.setChatAvailable(true);
    reconnectAttempts = 0;
    connectFailures = 0;
    signRateLimitedUntil = 0;
    setLiveStatus('connected', { roomId: state.roomId });
    broadcast(welcomeState());
    return state;
}

// Tenggang sebelum memutus TikTok setelah dasbor terakhir tertutup. Tanpa ini,
// reload halaman atau HP yang terkunci memaksa sambungan baru dari awal.
function scheduleClientGraceDisconnect() {
    if (clientGraceTimer || !desiredUsername) {
        return;
    }
    clientGraceTimer = setTimeout(() => {
        clientGraceTimer = null;
        if (wss.clients.size > 0) {
            return;
        }
        console.log(`Tidak ada dasbor ${Math.round(CLIENT_GRACE_MS / 1000)} detik; memutus TikTok.`);
        disconnectLive({ forget: true, forceStatus: true });
    }, CLIENT_GRACE_MS);
    if (typeof clientGraceTimer.unref === 'function') {
        clientGraceTimer.unref();
    }
}

function cancelClientGraceDisconnect() {
    if (clientGraceTimer) {
        clearTimeout(clientGraceTimer);
        clientGraceTimer = null;
    }
}

async function connectToLive(ws, username) {
    if (!USERNAME_PATTERN.test(username)) {
        send(ws, { type: 'error', message: 'Username TikTok tidak valid.' });
        return;
    }

    const normalized = username.replace(/^@/, '');
    if (tiktokLiveConnection && liveUsername === normalized && liveStatus === 'connected') {
        send(ws, { type: 'status', state: 'connected', username: normalized });
        return;
    }

    // Sambung ulang ke target yang sama sedang berjalan: cukup ikut menunggu,
    // jangan buka sambungan kedua (TikTok memutus yang lama bila dobel).
    if (normalized === desiredUsername && (reconnectInFlight || reconnectTimer)) {
        send(ws, {
            type: 'status',
            state: liveStatus,
            username: normalized,
            attempt: reconnectAttempts || undefined
        });
        return;
    }

    if (normalized !== desiredUsername) {
        desiredUsername = normalized;
        clearReconnect();
    }
    cancelClientGraceDisconnect();

    try {
        await openLiveConnection(normalized);
    } catch (err) {
        console.error('Failed to connect:', (err && err.message) || err);
        noteRateLimit(err);
        send(ws, {
            type: 'error',
            message: isRateLimitError(err)
                ? 'Layanan tanda tangan TikTok membatasi permintaan. Pasang TIKTOK_SIGN_API_KEY di server, '
                    + 'lalu tekan Hubungkan lagi.'
                : `Gagal menyambung ke @${normalized}: ${(err && err.message) || 'tidak diketahui'}. Mencoba lagi otomatis.`
        });
        scheduleReconnect('sambungan awal gagal');
    }
}

// Alamat lama halaman dashboard tetap hidup supaya bookmark dan tautan OBS
// yang sudah terpasang tidak berakhir 404.
app.get(['/paket.html', '/paket'], (req, res) => {
    res.redirect(301, '/dashboard.html');
});

// Halaman admin hanya untuk akun administrator yang masih aktif. Pemeriksaan
// ganda: di sini dan di setiap rute /api/admin/*.
app.get('/admin.html', (req, res, next) => {
    const resolved = sidAuth.resolveCredential(req);
    if (!resolved) {
        res.redirect(302, '/login.html');
        return;
    }
    if (!sidDb.isUserActive(resolved.user) || !sidConfig.isAdminEmail(resolved.user.email)) {
        res.redirect(302, '/dashboard.html');
        return;
    }
    next();
});

app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        live: liveUsername,
        target: desiredUsername,
        liveState: liveStatus,
        reconnectAttempts,
        signRateLimited: signRateLimitActive(),
        clients: wss.clients.size,
        sounds: availableSounds.size
    });
});

// Body JSON untuk API, kecuali webhook pembayaran: tanda tangannya dihitung
// dari body mentah, jadi harus dibaca sebagai buffer.
const jsonParser = express.json({ limit: '64kb' });
app.use((req, res, next) => (
    req.path === '/api/payments/webhook' ? next() : jsonParser(req, res, next)
));
app.use('/api', sidApi);

app.use('/tts', express.static(TTS_DIR, { maxAge: '1d', fallthrough: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
});

// Akses fitur utama: sesi Google (cookie/Authorization) atau kunci koneksi OBS
// yang sah, dan paket yang sudah aktif. Diperiksa di server, bukan di tampilan.
function accessFor(value) {
    const credential = value ? { headers: { authorization: `Bearer ${value}` } } : null;
    const resolved = credential ? sidAuth.resolveCredential(credential) : null;
    if (!resolved) {
        return { ok: false, code: 'AUTH_REQUIRED', message: 'Login Google diperlukan untuk memakai BULTOK.' };
    }
    const status = sidSubscription.statusFor(resolved.user.id);
    if (!status.active) {
        return {
            ok: false,
            code: 'SUBSCRIPTION_REQUIRED',
            message: 'Paket langganan belum aktif.',
            subscription: status
        };
    }
    return { ok: true, user: resolved.user, via: resolved.via, subscription: status };
}

wss.on('connection', (ws, req) => {
    console.log('WebSocket connection established.');
    cancelClientGraceDisconnect();
    ws.isAlive = true;
    ws.sidAccess = req ? accessFor(null) : null;
    if (req) {
        const resolved = sidAuth.resolveCredential(req);
        if (resolved) {
            const status = sidSubscription.statusFor(resolved.user.id);
            ws.sidAccess = status.active
                ? { ok: true, user: resolved.user, via: resolved.via, subscription: status }
                : {
                    ok: false,
                    code: 'SUBSCRIPTION_REQUIRED',
                    message: 'Paket langganan belum aktif.',
                    subscription: status
                };
        }
    }
    ws.on('pong', () => {
        ws.isAlive = true;
    });

    send(ws, {
        type: 'status',
        state: liveStatus,
        username: liveUsername || desiredUsername,
        attempt: reconnectAttempts || undefined
    });

    send(ws, welcomeState());

    ws.on('message', (message) => {
        let data;
        try {
            data = JSON.parse(message);
        } catch (err) {
            send(ws, { type: 'error', message: 'Format pesan tidak valid.' });
            return;
        }
        if (!data || typeof data !== 'object') {
            send(ws, { type: 'error', message: 'Format pesan tidak valid.' });
            return;
        }

        // Pesan yang menjalankan fitur utama wajib melewati pemeriksaan paket.
        const GATED = ['connect', 'welcome-set', 'welcome-preview', 'welcome-test-voice', 'welcome-reset'];
        if (GATED.includes(data.type)) {
            if (typeof data.key === 'string' && data.key) {
                const access = accessFor(data.key);
                ws.sidAccess = access;
            }
            if (!ws.sidAccess || !ws.sidAccess.ok) {
                const access = ws.sidAccess || { code: 'AUTH_REQUIRED', message: 'Login Google diperlukan.' };
                send(ws, {
                    type: 'access-denied',
                    code: access.code,
                    message: access.message,
                    subscription: access.subscription || null
                });
                return;
            }
        }

        switch (data.type) {
            case 'connect':
                connectToLive(ws, String(data.username || '').trim());
                break;
            case 'sound-ended':
                finishSound(Number(data.soundId));
                break;
            case 'welcome-get':
                send(ws, welcomeState());
                break;
            case 'welcome-set':
                welcome.updateSettings(data.settings);
                broadcast(welcomeState());
                break;
            case 'welcome-preview':
                try {
                    send(ws, { type: 'welcome-preview', ...welcome.preview({ name: data.name }) });
                } catch (err) {
                    send(ws, { type: 'error', message: `Pratinjau gagal: ${err.message}` });
                }
                break;
            case 'welcome-reset':
                welcome.resetPool();
                broadcast(welcomeState());
                break;
            case 'welcome-reset-stats':
                welcome.resetStats();
                broadcast(welcomeState());
                break;
            case 'welcome-test-voice':
                send(ws, { type: 'welcome-test-voice', ...welcome.testVoice(data.gender) });
                break;
            case 'welcome-stop-voice':
                welcome.stopVoice();
                break;
            case 'speak-ended':
                welcome.finishSpeaking(String(data.id || ''), Boolean(data.ok));
                break;
            default:
                send(ws, { type: 'error', message: `Tipe pesan tidak dikenal: ${data.type}` });
        }
    });

    ws.on('error', (err) => console.error('WebSocket error:', err && err.message));

    ws.on('close', () => {
        console.log('WebSocket connection closed.');
        if (wss.clients.size === 0) {
            stopAllSounds();
            scheduleClientGraceDisconnect();
        }
    });
});

// Buang koneksi yang sudah mati tanpa handshake close
const heartbeat = setInterval(() => {
    wss.clients.forEach((client) => {
        if (client.isAlive === false) {
            client.terminate();
            return;
        }
        client.isAlive = false;
        client.ping();
    });
}, HEARTBEAT_MS);

wss.on('close', () => clearInterval(heartbeat));

process.on('uncaughtException', (err) => console.error('Uncaught exception:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

sidDb.seedPackages();

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log('Komentar suara aktif:', Object.keys(soundMapping).join(', ') || '(tidak ada)');
});
