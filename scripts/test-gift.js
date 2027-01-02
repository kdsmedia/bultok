// Uji alur hadiah: server harus mengirim 'big-photo' + giftTier yang benar,
// termasuk saat TikTok tidak mengirim repeatEnd.
const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const WebSocket = require('ws');
const session = require('./helpers/session');

const PORT = 45871;
const connectorPath = require.resolve('tiktok-live-connector');

class FakeConnection extends EventEmitter {
    static instances = [];

    constructor(username) {
        super();
        this.username = username;
        FakeConnection.instances.push(this);
    }

    async connect() {
        return { roomId: 'room-uji' };
    }

    disconnect() {}
}

require.cache[connectorPath] = {
    id: connectorPath,
    filename: connectorPath,
    loaded: true,
    exports: { TikTokLiveConnection: FakeConnection }
};

// Data uji di direktori sementara, dan login Google disimulasikan lewat kunci RSA
// lokal (jalur verifikasi token yang sama dengan produksi).
session.useTempDataDir();
const { privateKey } = session.installTestKeys();
process.env.PORT = String(PORT);
require(path.join(__dirname, '..', 'server.js'));

function user(uniqueId) {
    return {
        userId: uniqueId,
        uniqueId,
        nickname: uniqueId,
        profilePictureMedium: { url: [`https://cdn.tiktok.com/${uniqueId}.jpg`] }
    };
}

function waitFor(predicate, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const timer = setInterval(() => {
            const value = predicate();
            if (value) {
                clearInterval(timer);
                resolve(value);
            } else if (Date.now() - started > timeoutMs) {
                clearInterval(timer);
                reject(new Error('timeout menunggu pesan'));
            }
        }, 25);
    });
}

let passed = 0;
let failed = 0;
const received = [];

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

function lastGift() {
    const photos = received.filter((message) => message.type === 'big-photo');
    return photos.length ? photos[photos.length - 1] : null;
}

function clearReceived() {
    received.length = 0;
}

async function waitForServer() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
            const response = await fetch(`http://127.0.0.1:${PORT}/health`);
            if (response.ok) {
                return;
            }
        } catch (err) {
            // server belum siap
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('server tidak siap');
}

async function main() {
    console.log('Uji hadiah dan bingkai VIP\n');
    await waitForServer();

    // Fitur utama hanya untuk paket aktif: siapkan akun + paket + kunci koneksi.
    const access = await session.activateSubscription(PORT, privateKey, {
        id: 'google-hadiah',
        email: 'hadiah@gmail.com',
        name: 'Penguji Hadiah'
    });

    const client = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((resolve, reject) => {
        client.once('open', resolve);
        client.once('error', reject);
    });
    client.on('message', (raw) => {
        try {
            received.push(JSON.parse(raw.toString()));
        } catch (err) {
            // abaikan pesan rusak
        }
    });
    client.send(JSON.stringify({ type: 'connect', username: 'ceps.art', key: access.key }));
    await waitFor(() => received.some((message) => message.type === 'status' && message.state === 'connected'));

    const liveConnection = FakeConnection.instances.at(-1);
    assert.ok(liveConnection, 'koneksi TikTok palsu sudah dibuat server');

    await test('hadiah tanpa repeatEnd tetap memunculkan foto pengirim', async () => {
        clearReceived();
        liveConnection.emit('gift', {
            user: user('pemberi_hadiah'),
            giftId: 5655,
            gift: { name: 'Rose', diamondCount: 1, streakable: true },
            repeatCount: 3,
            repeatEnd: 0
        });
        const message = await waitFor(lastGift);
        assert.strictEqual(message.type, 'big-photo');
        assert.strictEqual(message.userName, 'pemberi_hadiah');
        assert.strictEqual(message.giftCount, 3);
        assert.strictEqual(message.giftValue, 3);
        assert.strictEqual(message.giftTier, 1);
    });

    await test('foto memakai bingkai sesuai nilai hadiah (VIP 5)', async () => {
        clearReceived();
        liveConnection.emit('gift', {
            user: user('sultan'),
            giftId: 9999,
            gift: { name: 'Lion', diamondCount: 400, streakable: false },
            repeatCount: 3,
            repeatEnd: 1
        });
        const message = await waitFor(lastGift);
        assert.strictEqual(message.giftTier, 5);
        assert.strictEqual(message.giftValue, 1200);
    });

    await test('satu foto saja untuk rangkaian hadiah yang sama', async () => {
        clearReceived();
        for (let i = 1; i <= 3; i += 1) {
            liveConnection.emit('gift', {
                user: user('streaker'),
                giftId: 7777,
                gift: { name: 'Heart', diamondCount: 5, streakable: true },
                repeatCount: i,
                repeatEnd: 0
            });
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        await waitFor(lastGift, 6000);
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const photos = received.filter((message) => message.type === 'big-photo');
        assert.strictEqual(photos.length, 1, `harus 1 foto, dapat ${photos.length}`);
        assert.strictEqual(photos[0].giftCount, 3);
        assert.strictEqual(photos[0].giftTier, 2);
    });

    client.close();
    console.log(`\n${passed} lulus, ${failed} gagal`);
    process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
