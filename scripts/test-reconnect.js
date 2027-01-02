// Uji ketahanan koneksi TikTok: sambung ulang tidak pernah menyerah, instance
// dipakai ulang, connect yang menggantung dibatalkan, dan dasbor yang menutup
// sebentar tidak memutus live.
const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const WebSocket = require('ws');
const session = require('./helpers/session');

const PORT = 45893;
const connectorPath = require.resolve('tiktok-live-connector');

// Jeda dipercepat supaya pengujian cepat, tetapi jalur kodenya sama.
process.env.BULTOK_RECONNECT_START_MS = '40';
process.env.BULTOK_RECONNECT_MAX_MS = '80';
process.env.BULTOK_CONNECT_TIMEOUT_MS = '250';
process.env.BULTOK_CLIENT_GRACE_MS = '400';
process.env.BULTOK_RATE_LIMIT_PAUSE_MS = '400';

class FakeConnection extends EventEmitter {
    static instances = [];
    static failures = 0;
    static rateLimits = 0;
    static hang = false;
    static disconnects = 0;

    constructor(username, options) {
        super();
        this.username = username;
        this.options = options || {};
        FakeConnection.instances.push(this);
    }

    async connect() {
        if (FakeConnection.hang) {
            return new Promise(() => {});
        }
        if (FakeConnection.rateLimits > 0) {
            FakeConnection.rateLimits -= 1;
            const err = new Error('Rate Limited: Too many connections started, try again later.');
            err.name = 'SignatureRateLimitError';
            err.retryAfter = 0;
            throw err;
        }
        if (FakeConnection.failures > 0) {
            FakeConnection.failures -= 1;
            throw new Error('TikTok sedang sibuk');
        }
        return { roomId: 'room-uji' };
    }

    disconnect() {
        FakeConnection.disconnects += 1;
    }
}

require.cache[connectorPath] = {
    id: connectorPath,
    filename: connectorPath,
    loaded: true,
    exports: { TikTokLiveConnection: FakeConnection }
};

session.useTempDataDir();
const { privateKey } = session.installTestKeys();
process.env.PORT = String(PORT);
require(path.join(__dirname, '..', 'server.js'));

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 8000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const value = predicate();
        if (value) {
            return value;
        }
        await sleep(20);
    }
    throw new Error('timeout menunggu keadaan yang diharapkan');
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
        await sleep(50);
    }
    throw new Error('server tidak siap');
}

function openClient() {
    const client = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const messages = [];
    client.on('message', (raw) => {
        try {
            messages.push(JSON.parse(raw.toString()));
        } catch (err) {
            // abaikan pesan rusak
        }
    });
    return new Promise((resolve, reject) => {
        client.once('open', () => resolve({ client, messages }));
        client.once('error', reject);
    });
}

function lastStatus(messages) {
    const statuses = messages.filter((message) => message.type === 'status');
    return statuses.length ? statuses[statuses.length - 1] : null;
}

async function main() {
    console.log('Uji ketahanan koneksi TikTok\n');
    await waitForServer();

    const access = await session.activateSubscription(PORT, privateKey, {
        id: 'google-tahan',
        email: 'tahan@gmail.com',
        name: 'Penguji Ketahanan'
    });

    let { client, messages } = await openClient();
    client.send(JSON.stringify({ type: 'connect', username: 'ceps.art', key: access.key }));
    await waitFor(() => lastStatus(messages) && lastStatus(messages).state === 'connected');

    await test('koneksi memakai batas hening yang jauh lebih longgar', () => {
        const options = FakeConnection.instances[0].options || {};
        const wsConfig = options.wsConfigOverrides || {};
        assert.ok(
            wsConfig.DEFAULT_WS_INACTIVITY_TIMEOUT > 35000,
            `batas hening harus lebih longgar dari bawaan 35 detik, dapat ${wsConfig.DEFAULT_WS_INACTIVITY_TIMEOUT}`
        );
        assert.strictEqual(wsConfig.DEFAULT_WS_PING_INTERVAL, 10000, 'denyut tetap 10 detik');
    });

    await test('putus sebentar pulih memakai instance yang sama', async () => {
        messages.length = 0;
        const before = FakeConnection.instances.length;
        FakeConnection.instances.at(-1).emit('disconnected');
        await waitFor(() => lastStatus(messages) && lastStatus(messages).state === 'reconnecting');
        await waitFor(() => lastStatus(messages) && lastStatus(messages).state === 'connected');
        assert.strictEqual(
            FakeConnection.instances.length,
            before,
            'sambung ulang tidak boleh membuat instance baru (sesi TikTok tetap)'
        );
        assert.ok(messages.some((message) => message.type === 'status' && message.attempt >= 1),
            'status menyambung ulang menyebut nomor percobaan');
    });

    await test('sambung ulang tidak menyerah setelah puluhan percobaan', async () => {
        messages.length = 0;
        FakeConnection.failures = 34;
        FakeConnection.instances.at(-1).emit('disconnected');
        const late = await waitFor(
            () => messages.some((message) => message.type === 'status' && message.attempt >= 31),
            15000
        );
        assert.ok(late, 'percobaan ke-31 dan seterusnya tetap dijalankan');
        FakeConnection.failures = 0;
        await waitFor(() => lastStatus(messages) && lastStatus(messages).state === 'connected', 15000);
    });

    await test('connect yang menggantung dibatalkan lalu dicoba lagi', async () => {
        messages.length = 0;
        FakeConnection.hang = true;
        const before = FakeConnection.instances.length;
        FakeConnection.instances.at(-1).emit('disconnected');
        await waitFor(() => FakeConnection.instances.length > before, 4000);
        assert.ok(
            FakeConnection.instances.length > before,
            'percobaan yang menggantung dibuang, bukan menahan status selamanya'
        );
        FakeConnection.hang = false;
        await waitFor(() => lastStatus(messages) && lastStatus(messages).state === 'connected', 8000);
    });

    await test('batas layanan tanda tangan dihormati dengan jeda panjang', async () => {
        messages.length = 0;
        FakeConnection.rateLimits = 1;
        FakeConnection.instances.at(-1).emit('disconnected');
        const notice = await waitFor(
            () => messages.find((message) => message.type === 'status'
                && String(message.message || '').includes('tanda tangan')),
            5000
        );
        assert.ok(notice, 'panel diberi tahu bahwa layanan tanda tangan membatasi permintaan');
        await waitFor(() => lastStatus(messages) && lastStatus(messages).state === 'connected', 8000);
    });

    await test('dua dasbor menekan Hubungkan bersamaan hanya membuka satu socket', async () => {
        const before = FakeConnection.instances.length;
        const second = await openClient();
        client.send(JSON.stringify({ type: 'connect', username: 'ceps.art', key: access.key }));
        second.client.send(JSON.stringify({ type: 'connect', username: 'ceps.art', key: access.key }));
        await waitFor(() => lastStatus(second.messages) && lastStatus(second.messages).state === 'connected', 4000);
        await sleep(150);
        assert.strictEqual(
            FakeConnection.instances.length,
            before,
            'tab kedua tidak boleh membuat socket TikTok tambahan'
        );
        second.client.close();
    });

    await test('dasbor ditutup sebentar tidak memutus live', async () => {
        const before = FakeConnection.instances.length;
        client.close();
        await sleep(150);
        const reopened = await openClient();
        client = reopened.client;
        messages = reopened.messages;
        await waitFor(() => lastStatus(messages) && lastStatus(messages).state === 'connected', 3000);
        assert.strictEqual(lastStatus(messages).state, 'connected', 'koneksi TikTok masih hidup saat dasbor kembali');
        assert.strictEqual(FakeConnection.instances.length, before, 'tidak ada sambungan TikTok baru');
    });

    await test('setelah tenggang habis tanpa dasbor, koneksi dilepas dengan rapi', async () => {
        const disconnectsBefore = FakeConnection.disconnects;
        client.close();
        await sleep(700);
        const reopened = await openClient();
        client = reopened.client;
        messages = reopened.messages;
        await waitFor(() => lastStatus(messages) !== null, 3000);
        assert.strictEqual(lastStatus(messages).state, 'idle', 'status kembali idle setelah tenggang');
        assert.ok(FakeConnection.disconnects > disconnectsBefore, 'socket TikTok ditutup, tidak menggantung');
    });

    client.close();
    console.log(`\n${passed} lulus, ${failed} gagal`);
    process.exit(failed ? 1 : 0);
}

main().catch((err) => {
    console.error('GALAT:', err.message);
    process.exit(1);
});
