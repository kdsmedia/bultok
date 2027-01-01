const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { WebcastPushConnection } = require('tiktok-live-connector');
const path = require('path');

// Create Express app and HTTP server
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, maxPayload: 1024 * 1024 });

// Serve static files from the 'public' directory
app.use(express.static(path.join(__dirname, 'public')));

// Variable to hold TikTok username
let tiktokLiveConnection = null;
let liveUsername = null;

const USERNAME_PATTERN = /^[a-zA-Z0-9._]{1,24}$/;
const MAX_PHOTOS_PER_LIKE = 20;
const SOUND_FALLBACK_MS = 15000;

// Antrean suara: satu suara diputar bergantian agar tidak saling menimpa
const soundQueue = [];
let currentSound = null;
let soundSeq = 0;
let soundTimeout = null;

// Pemetaan komentar ke file suara
const soundMapping = {
    '1': 'sounds/1.mp3',
    '2': 'sounds/2.mp3',
    '3': 'sounds/3.mp3',
    '4': 'sounds/4.mp3',
    '5': 'sounds/ahh.mp3',
    '6': 'sounds/6.mp3',
    '7': 'sounds/7.mp3',
    '8': 'sounds/8.mp3',
    '9': 'sounds/9.mp3',
    '10': 'sounds/10.mp3',
    '11': 'sounds/11.mp3',
    '12': 'sounds/12.mp3',
    '13': 'sounds/13.mp3',
    '14': 'sounds/14.mp3',
    '15': 'sounds/15.mp3',
    '16': 'sounds/16.mp3',
    '17': 'sounds/17.mp3',
    '18': 'sounds/18.mp3',
    '19': 'sounds/19.mp3',
    '20': 'sounds/20.mp3',
    'm': 'sounds/1.mp3',
    'assalamualaikum': 'sounds/salam.mp3',
    'halo': 'sounds/hallo.mp3'
};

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

// Suara
function playSound(soundPath) {
    soundQueue.push(soundPath);
    playNextSound();
}

function playNextSound() {
    if (currentSound || soundQueue.length === 0) {
        return;
    }
    const soundPath = soundQueue.shift();
    currentSound = { id: ++soundSeq, path: soundPath };
    broadcast({ type: 'play-sound', sound: soundPath, soundId: currentSound.id });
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

function stopAllSounds() {
    soundQueue.length = 0;
    clearTimeout(soundTimeout);
    soundTimeout = null;
    currentSound = null;
    broadcast({ type: 'stop-sound' });
}

// Event handler TikTok
function handleMemberJoin(data) {
    console.log(`${data.uniqueId} joined the stream!`);
    broadcast({ type: 'floating-photo', profilePictureUrl: data.profilePictureUrl, userName: data.uniqueId });
    playSound('sounds/hallo.mp3');
}

function handleGift(data) {
    if (data.giftType === 1 && !data.repeatEnd) {
        console.log(`${data.uniqueId} is sending gift ${data.giftName} x${data.repeatCount}`);
        return;
    }
    console.log(`${data.uniqueId} has sent gift ${data.giftName} x${data.repeatCount}`);
    broadcast({ type: 'big-photo', profilePictureUrl: data.profilePictureUrl, userName: data.uniqueId });
    playSound('sounds/winner.mp3');
}

function handleLike(data) {
    console.log(`${data.uniqueId} sent ${data.likeCount} likes`);
    // Dibatasi agar like yang membanjir tidak membuat ribuan timer sekaligus
    const photoCount = Math.min(data.likeCount, MAX_PHOTOS_PER_LIKE);
    for (let i = 0; i < photoCount; i++) {
        setTimeout(() => {
            broadcast({ type: 'floating-photo', profilePictureUrl: data.profilePictureUrl, userName: data.uniqueId });
        }, i * 300);
    }
}

function handleShare(data) {
    console.log(`${data.uniqueId} shared the stream!`);
    broadcast({ type: 'floating-photo', profilePictureUrl: data.profilePictureUrl, userName: data.uniqueId });
    playSound('sounds/kentut.mp3');
}

function handleEnvelope(data) {
    console.log('Envelope received:', data);
    playSound('sounds/anjay.mp3');
}

function handleChat(data) {
    console.log(`${data.uniqueId} (userId:${data.userId}) writes: ${data.comment}`);
    broadcast({ type: 'chat', userName: data.uniqueId, comment: data.comment });

    const comment = data.comment.trim();
    const soundFile = soundMapping[comment];
    if (soundFile) {
        playSound(soundFile);
    }
    if (comment.toLowerCase() === 'ganti') {
        stopAllSounds();
    }
}

function registerHandlers(connection) {
    connection.on('connected', (state) => console.log('Hurray! Connected!', state));
    connection.on('disconnected', () => console.log('Disconnected :('));
    connection.on('streamEnd', () => {
        console.log('Stream ended');
        broadcast({ type: 'status', state: 'ended', message: 'Live sudah berakhir.' });
        disconnectLive();
    });
    connection.on('member', handleMemberJoin);
    connection.on('gift', handleGift);
    connection.on('like', handleLike);
    connection.on('share', handleShare);
    connection.on('envelope', handleEnvelope);
    connection.on('chat', handleChat);
    connection.on('roomUser', (data) => broadcast({ type: 'roomUser', viewerCount: data.viewerCount }));
}

function disconnectLive() {
    if (!tiktokLiveConnection) {
        return;
    }
    try {
        tiktokLiveConnection.disconnect();
    } catch (err) {
        console.error('Failed to disconnect', err);
    }
    tiktokLiveConnection = null;
    liveUsername = null;
}

async function connectToLive(ws, username) {
    if (!USERNAME_PATTERN.test(username)) {
        send(ws, { type: 'error', message: 'Username TikTok tidak valid.' });
        return;
    }
    if (tiktokLiveConnection && liveUsername === username) {
        send(ws, { type: 'status', state: 'connected', username });
        return;
    }

    disconnectLive();
    liveUsername = username;
    broadcast({ type: 'status', state: 'connecting', username });
    console.log('Connecting to TikTok with username:', username);

    const connection = new WebcastPushConnection(username);
    tiktokLiveConnection = connection;
    registerHandlers(connection);

    try {
        const state = await connection.connect();
        console.log(`Connected to roomId ${state.roomId}`);
        broadcast({ type: 'status', state: 'connected', username, roomId: state.roomId });
    } catch (err) {
        console.error('Failed to connect', err);
        broadcast({
            type: 'status',
            state: 'error',
            username,
            message: err.message || 'Gagal terhubung ke live TikTok.'
        });
        disconnectLive();
    }
}

// WebSocket connection handling
wss.on('connection', (ws) => {
    console.log('WebSocket connection established.');

    send(ws, {
        type: 'status',
        state: tiktokLiveConnection ? 'connected' : 'idle',
        username: liveUsername
    });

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

        switch (data.type) {
            case 'connect':
                connectToLive(ws, String(data.username || '').trim());
                break;
            case 'sound-ended':
                finishSound(Number(data.soundId));
                break;
            default:
                send(ws, { type: 'error', message: `Tipe pesan tidak dikenal: ${data.type}` });
        }
    });

    ws.on('error', (err) => console.error('WebSocket error', err));

    ws.on('close', () => {
        console.log('WebSocket connection closed.');
        if (wss.clients.size === 0) {
            stopAllSounds();
            disconnectLive();
        }
    });
});

// Start the server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
