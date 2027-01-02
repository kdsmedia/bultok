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

let tiktokLiveConnection = null;
let liveUsername = null;
let desiredUsername = null;
let liveStatus = 'idle';
let reconnectAttempts = 0;
let reconnectTimer = null;

const MAX_RECONNECT_ATTEMPTS = 30;
const RECONNECT_BASE_MS = 3000;
const RECONNECT_MAX_MS = 60000;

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

function registerHandlers(connection) {
    connection.on('connected', (state) => console.log(`Hurray! Connected! roomId ${state.roomId}`));
    connection.on('disconnected', () => {
        console.log('Disconnected :(');
        if (connection !== tiktokLiveConnection) {
            return;
        }
        tiktokLiveConnection = null;
        liveUsername = null;
        welcome.setChatAvailable(false);
        scheduleReconnect('koneksi terputus');
    });
    connection.on('error', (err) => {
        console.error('TikTok connection error:', (err && err.message) || err);
        if (connection === tiktokLiveConnection) {
            scheduleReconnect('error koneksi');
        }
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

function disconnectLive(options = {}) {
    if (options.forget) {
        desiredUsername = null;
        clearReconnect();
    }
    if (!tiktokLiveConnection) {
        if (options.forget) {
            setLiveStatus('idle');
        }
        return;
    }
    const connection = tiktokLiveConnection;
    tiktokLiveConnection = null;
    liveUsername = null;
    welcome.setChatAvailable(false);
    Promise.resolve()
        .then(() => connection.disconnect())
        .catch((err) => console.error('Failed to disconnect:', err && err.message));
}

function scheduleReconnect(reason) {
    if (!desiredUsername || reconnectTimer) {
        return;
    }
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        console.log(`Sambung ulang otomatis menyerah setelah ${reconnectAttempts} percobaan.`);
        setLiveStatus('error', {
            message: 'Gagal menyambung ulang otomatis. Tekan Hubungkan lagi.'
        });
        return;
    }
    reconnectAttempts += 1;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** (reconnectAttempts - 1), RECONNECT_MAX_MS);
    console.log(
        `Menyambung ulang @${desiredUsername} dalam ${Math.round(delay / 1000)} detik ` +
        `(percobaan ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}) — ${reason}`
    );
    setLiveStatus('reconnecting', {
        attempt: reconnectAttempts,
        message: `Menyambung ulang otomatis (percobaan ${reconnectAttempts})`
    });
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        attemptReconnect();
    }, delay);
}

async function attemptReconnect() {
    if (!desiredUsername) {
        return;
    }
    try {
        await openLiveConnection(desiredUsername, { reconnecting: true });
    } catch (err) {
        console.error('Sambung ulang gagal:', err && err.message);
        disconnectLive();
        scheduleReconnect('sambung ulang gagal');
    }
}

async function openLiveConnection(username, options = {}) {
    disconnectLive();
    liveUsername = username;
    if (options.reconnecting) {
        setLiveStatus('reconnecting', {
            attempt: reconnectAttempts,
            message: `Menyambung ulang otomatis (percobaan ${reconnectAttempts})`
        });
    } else {
        setLiveStatus('connecting');
    }
    console.log('Connecting to TikTok with username:', username);

    const connection = new TikTokLiveConnection(username);
    tiktokLiveConnection = connection;
    registerHandlers(connection);

    const state = await connection.connect();
    console.log(`Connected to roomId ${state.roomId}`);
    welcome.setChatAvailable(true);
    reconnectAttempts = 0;
    setLiveStatus('connected', { roomId: state.roomId });
    broadcast(welcomeState());
    return state;
}

async function connectToLive(ws, username) {
    if (!USERNAME_PATTERN.test(username)) {
        send(ws, { type: 'error', message: 'Username TikTok tidak valid.' });
        return;
    }

    const normalized = username.replace(/^@/, '');
    if (tiktokLiveConnection && liveUsername === normalized) {
        send(ws, { type: 'status', state: 'connected', username: normalized });
        return;
    }

    desiredUsername = normalized;
    clearReconnect();

    try {
        await openLiveConnection(normalized);
    } catch (err) {
        console.error('Failed to connect:', err && err.message);
        disconnectLive();
        setLiveStatus('error', {
            message: (err && err.message) || 'Gagal terhubung ke live TikTok.'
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
            disconnectLive();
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
