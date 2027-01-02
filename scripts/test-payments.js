// Uji paket, pembelian, QRIS, konfirmasi/penolakan admin, dan masa aktif.
const assert = require('assert');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const path = require('path');
const WebSocket = require('ws');
const session = require('./helpers/session');

const PORT = 45882;

const connectorPath = require.resolve('tiktok-live-connector');
class FakeConnection extends EventEmitter {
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

session.useTempDataDir();
const { privateKey } = session.installTestKeys();
process.env.PORT = String(PORT);
require(path.join(__dirname, '..', 'server.js'));
const db = require('../lib/db');
const subscription = require('../lib/subscription');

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

async function waitForServer() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
            const response = await fetch(`http://127.0.0.1:${PORT}/health`);
            if (response.ok) {
                return;
            }
        } catch (err) {
            // belum siap
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('server tidak siap');
}

function wsMessages(key, username = 'ceps.art') {
    return new Promise((resolve, reject) => {
        const client = new WebSocket(`ws://127.0.0.1:${PORT}`);
        const messages = [];
        const timer = setTimeout(() => {
            client.close();
            resolve(messages);
        }, 1200);
        client.on('open', () => {
            client.send(JSON.stringify({ type: 'connect', username, key }));
        });
        client.on('message', (raw) => {
            try {
                messages.push(JSON.parse(raw.toString()));
            } catch (err) {
                // abaikan
            }
        });
        client.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
        });
    });
}

// Menyambung lalu mengirim satu pesan saja, tanpa pesan connect lebih dulu.
function wsSendOnly(payload) {
    return new Promise((resolve, reject) => {
        const client = new WebSocket(`ws://127.0.0.1:${PORT}`);
        const messages = [];
        const timer = setTimeout(() => {
            client.close();
            resolve(messages);
        }, 1200);
        client.on('open', () => {
            client.send(JSON.stringify(payload));
        });
        client.on('message', (raw) => {
            try {
                messages.push(JSON.parse(raw.toString()));
            } catch (err) {
                // abaikan
            }
        });
        client.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
        });
    });
}

const ADMIN = session.ADMIN;

async function main() {
    console.log('Uji paket, pembelian, dan aktivasi\n');
    await waitForServer();

    const admin = await session.login(PORT, privateKey, ADMIN);

    await test('tiga paket tampil dengan harga dan durasi sesuai ketentuan', async () => {
        const result = await session.api(PORT, '/packages');
        assert.strictEqual(result.status, 200);
        const list = result.body.packages.map((item) => ({ days: item.days, price: item.price }));
        assert.deepStrictEqual(list, [
            { days: 7, price: 25000 },
            { days: 15, price: 60000 },
            { days: 30, price: 90000 }
        ]);
    });

    await test('pengguna tanpa paket tidak bisa menjalankan fitur utama', async () => {
        const user = await session.login(PORT, privateKey, {
            id: 'google-tanpa-paket',
            email: 'tanpapaket@gmail.com',
            name: 'Tanpa Paket'
        });
        const key = await session.api(PORT, '/keys', { cookie: user.cookie, body: { name: 'OBS' } });
        const messages = await wsMessages(key.body.key);
        const denied = messages.find((item) => item.type === 'access-denied');
        assert.ok(denied, 'server harus menolak connect tanpa paket aktif');
        assert.strictEqual(denied.code, 'SUBSCRIPTION_REQUIRED');
        assert.ok(!messages.some((item) => item.type === 'status' && item.state === 'connected'),
            'koneksi TikTok tidak boleh dibuka');
    });

    await test('tanpa kredensial sama sekali ditolak dengan AUTH_REQUIRED', async () => {
        const messages = await wsMessages('');
        const denied = messages.find((item) => item.type === 'access-denied');
        assert.ok(denied);
        assert.strictEqual(denied.code, 'AUTH_REQUIRED');
    });

    const buyer = await session.login(PORT, privateKey, {
        id: 'google-pembeli',
        email: 'pembeli@gmail.com',
        name: 'Pembeli Uji'
    });

    let firstTransaction = null;

    await test('pembelian membuat ID transaksi unik dan menyimpan data', async () => {
        const result = await session.api(PORT, '/transactions', {
            cookie: buyer.cookie,
            body: { packageId: 'PKG-P7' }
        });
        assert.strictEqual(result.status, 201);
        firstTransaction = result.body.transaction;
        assert.match(firstTransaction.id, /^BLT-TRX-\d{4}-\d{6}$/);
        assert.strictEqual(firstTransaction.amount, 25000);
        assert.strictEqual(firstTransaction.status, 'MENUNGGU_PEMBAYARAN');
        assert.strictEqual(firstTransaction.packageDays, 7);
        assert.strictEqual(result.body.payments.configured, true, 'QRIS merchant harus siap dipakai');
        assert.strictEqual(result.body.payments.mode, 'local');

        // QRIS dinamis: nominal disisipkan server, CRC sah, tag 54 sesuai harga paket.
        const payload = result.body.transaction.payment.qrString;
        assert.ok(payload, 'transaksi harus punya payload QRIS');
        const qris = require('../lib/payments/qris-payload');
        assert.strictEqual(qris.verify(payload).ok, true, 'CRC payload QRIS harus sah');
        const fields = qris.parseTlv(payload.replace(/6304[0-9A-F]{4}$/, ''));
        const amountTag = fields.find((field) => field.tag === '54');
        assert.ok(amountTag, 'tag 54 (nominal) harus ada');
        assert.strictEqual(amountTag.value, '25000', 'nominal QRIS harus sama dengan harga paket');
        assert.strictEqual(payload.replace(/6304[0-9A-F]{4}$/, '').includes('6304'), false);
    });

    await test('nominal dan durasi tidak bisa diubah dari sisi klien', async () => {
        const result = await session.api(PORT, '/transactions', {
            cookie: buyer.cookie,
            body: { packageId: 'PKG-P7', price: 1000, amount: 1000, days: 365, status: 'BERHASIL' }
        });
        assert.strictEqual(result.status, 201);
        assert.strictEqual(result.body.transaction.amount, 25000);
        assert.strictEqual(result.body.transaction.packageDays, 7);
        assert.strictEqual(result.body.transaction.status, 'MENUNGGU_PEMBAYARAN');
        assert.notStrictEqual(result.body.transaction.id, firstTransaction.id);
    });

    await test('transaksi langsung muncul di admin panel', async () => {
        const result = await session.api(PORT, '/admin/transactions?status=MENUNGGU_PEMBAYARAN', {
            cookie: admin.cookie
        });
        assert.strictEqual(result.status, 200);
        const found = result.body.transactions.find((item) => item.id === firstTransaction.id);
        assert.ok(found, 'transaksi baru harus terlihat admin');
        assert.strictEqual(found.buyer.email, 'pembeli@gmail.com');
    });

    await test('pengguna hanya melihat transaksi miliknya', async () => {
        const owner = await session.api(PORT, '/transactions', { cookie: buyer.cookie });
        assert.ok(owner.body.transactions.every((item) => item.id.startsWith('BLT-TRX-')));
        const other = await session.login(PORT, privateKey, {
            id: 'google-lain-lagi',
            email: 'lain@gmail.com',
            name: 'Orang Lain'
        });
        const theirs = await session.api(PORT, '/transactions', { cookie: other.cookie });
        assert.strictEqual(theirs.body.transactions.length, 0, 'transaksi orang lain tidak boleh terlihat');
        const peek = await session.api(PORT, `/transactions/${firstTransaction.id}`, { cookie: other.cookie });
        assert.strictEqual(peek.status, 404);
    });

    await test('bukan admin tidak bisa mengonfirmasi pembayaran', async () => {
        const denied = await session.api(PORT, `/admin/transactions/${firstTransaction.id}/confirm`, {
            cookie: buyer.cookie,
            body: {}
        });
        assert.strictEqual(denied.status, 403);
        const still = await session.api(PORT, `/transactions/${firstTransaction.id}`, { cookie: buyer.cookie });
        assert.strictEqual(still.body.transaction.status, 'MENUNGGU_PEMBAYARAN');
    });

    await test('paket belum aktif sebelum admin mengonfirmasi', async () => {
        const status = await session.api(PORT, '/subscription', { cookie: buyer.cookie });
        assert.notStrictEqual(status.body.subscription.state, 'AKTIF');
        assert.ok(status.body.subscription.pending, 'harus ada transaksi menunggu konfirmasi');
        assert.strictEqual(status.body.subscription.pending.status, 'MENUNGGU_PEMBAYARAN');
    });

    await test('konfirmasi admin mengaktifkan paket dan mencatat admin', async () => {
        const result = await session.api(PORT, `/admin/transactions/${firstTransaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        assert.strictEqual(result.status, 200);
        assert.strictEqual(result.body.transaction.status, 'BERHASIL');
        assert.strictEqual(result.body.transaction.verification.adminEmail, ADMIN.email);
        assert.strictEqual(result.body.subscription.state, 'AKTIF');
        assert.strictEqual(result.body.subscription.package.name, 'PAKET 1 - 7 HARI');
    });

    await test('masa aktif dihitung dari waktu konfirmasi', async () => {
        const record = db.getTransaction(firstTransaction.id);
        const started = Date.parse(record.subscription.startedAt);
        const ended = Date.parse(record.subscription.endsAt);
        const now = Date.now();
        assert.ok(Math.abs(started - now) < 60_000, 'mulai harus saat konfirmasi, bukan saat transaksi dibuat');
        assert.strictEqual(Math.round((ended - started) / (24 * 3600 * 1000)), 7);
    });

    await test('konfirmasi ganda ditolak', async () => {
        const again = await session.api(PORT, `/admin/transactions/${firstTransaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        assert.strictEqual(again.status, 409);
        assert.strictEqual(again.body.code, 'ALREADY_CONFIRMED');
    });

    await test('paket aktif membuka fitur utama', async () => {
        const key = await session.api(PORT, '/keys', { cookie: buyer.cookie, body: { name: 'OBS aktif' } });
        const messages = await wsMessages(key.body.key);
        assert.ok(messages.some((item) => item.type === 'status' && item.state === 'connected'),
            'connect harus diteruskan setelah paket aktif');
        assert.ok(!messages.some((item) => item.type === 'access-denied'));
    });

    await test('kunci OBS diterima pada pesan sambutan walau belum connect', async () => {
        const key = await session.api(PORT, '/keys', { cookie: buyer.cookie, body: { name: 'OBS sambutan' } });
        const denganKunci = await wsSendOnly({ type: 'welcome-preview', key: key.body.key, text: 'halo' });
        assert.ok(!denganKunci.some((item) => item.type === 'access-denied'),
            'kunci di pesan sambutan harus diterima server');
        const tanpaKunci = await wsSendOnly({ type: 'welcome-preview', text: 'halo' });
        assert.strictEqual(tanpaKunci.find((item) => item.type === 'access-denied').code, 'AUTH_REQUIRED');
    });

    await test('overlay mengirim kunci OBS di semua pesan dan ikut di pemeriksaan akses', async () => {
        const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'index.html'), 'utf8');
        assert.ok(html.includes('/api/auth/me?key='), 'pemeriksaan berkala harus membawa kunci OBS');
        assert.ok(!html.includes("payload.type === 'connect' && connectionKey()"),
            'kunci tidak boleh hanya dikirim untuk pesan connect');
    });

    await test('pembelian saat masih aktif masuk antrean setelah paket lama', async () => {
        const second = await session.api(PORT, '/transactions', {
            cookie: buyer.cookie,
            body: { packageId: 'PKG-P15' }
        });
        assert.strictEqual(second.status, 201);
        const confirm = await session.api(PORT, `/admin/transactions/${second.body.transaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        assert.strictEqual(confirm.status, 200);
        const oldRecord = db.getTransaction(firstTransaction.id);
        const newRecord = db.getTransaction(second.body.transaction.id);
        assert.strictEqual(newRecord.subscription.startedAt, oldRecord.subscription.endsAt,
            'paket baru mulai tepat saat paket lama berakhir');
        assert.strictEqual(confirm.body.subscription.state, 'AKTIF');
        assert.strictEqual(confirm.body.subscription.package.name, 'PAKET 1 - 7 HARI',
            'paket yang sedang berjalan belum boleh tergeser');
        assert.ok(confirm.body.subscription.queued, 'paket baru tercatat sebagai antrean');
    });

    await test('penolakan admin menyimpan alasan dan tidak mengaktifkan paket', async () => {
        const other = await session.login(PORT, privateKey, {
            id: 'google-ditolak',
            email: 'ditolak@gmail.com',
            name: 'Ditolak'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: other.cookie,
            body: { packageId: 'PKG-P30' }
        });
        const reject = await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/reject`, {
            cookie: admin.cookie,
            body: { reason: 'Nominal pembayaran tidak sesuai.' }
        });
        assert.strictEqual(reject.status, 200);
        assert.strictEqual(reject.body.transaction.status, 'DITOLAK');
        assert.strictEqual(reject.body.transaction.verification.note, 'Nominal pembayaran tidak sesuai.');
        assert.notStrictEqual(reject.body.subscription.state, 'AKTIF');

        const confirmAfter = await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        assert.strictEqual(confirmAfter.status, 409);

        const status = await session.api(PORT, '/subscription', { cookie: other.cookie });
        assert.strictEqual(status.body.subscription.state, 'DITOLAK');
        assert.strictEqual(status.body.subscription.lastTransaction.rejectionReason, 'Nominal pembayaran tidak sesuai.');
    });

    await test('penolakan wajib punya alasan', async () => {
        const other = await session.login(PORT, privateKey, {
            id: 'google-tanpa-alasan',
            email: 'tanpaalasan@gmail.com',
            name: 'Tanpa Alasan'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: other.cookie,
            body: { packageId: 'PKG-P7' }
        });
        const reject = await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/reject`, {
            cookie: admin.cookie,
            body: {}
        });
        assert.strictEqual(reject.status, 400);
        assert.strictEqual(reject.body.code, 'REASON_REQUIRED');
    });

    await test('paket yang dimatikan admin tidak bisa dibeli', async () => {
        await session.api(PORT, '/admin/packages/PKG-P30', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: false }
        });
        const publicList = await session.api(PORT, '/packages');
        assert.ok(!publicList.body.packages.some((item) => item.id === 'PKG-P30'), 'paket OFF tidak ditawarkan');

        const purchase = await session.api(PORT, '/transactions', {
            cookie: buyer.cookie,
            body: { packageId: 'PKG-P30' }
        });
        assert.strictEqual(purchase.status, 409);
        assert.strictEqual(purchase.body.code, 'PACKAGE_INACTIVE');

        await session.api(PORT, '/admin/packages/PKG-P30', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: true }
        });
    });

    await test('paket kedaluwarsa otomatis menghentikan akses', async () => {
        const other = await session.login(PORT, privateKey, {
            id: 'google-kedaluwarsa',
            email: 'kedaluwarsa@gmail.com',
            name: 'Kedaluwarsa'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: other.cookie,
            body: { packageId: 'PKG-P7' }
        });
        await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        const key = await session.api(PORT, '/keys', { cookie: other.cookie, body: { name: 'OBS' } });

        let connected = await wsMessages(key.body.key);
        assert.ok(connected.some((item) => item.type === 'status' && item.state === 'connected'));

        // Majukan waktu: masa aktif dipindah ke masa lalu.
        const record = db.getTransaction(purchase.body.transaction.id);
        record.subscription.startedAt = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
        record.subscription.endsAt = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
        db.saveTransaction(record);

        const status = await session.api(PORT, '/subscription', { cookie: other.cookie });
        assert.strictEqual(status.body.subscription.state, 'KEDALUWARSA');

        const blocked = await wsMessages(key.body.key);
        const denied = blocked.find((item) => item.type === 'access-denied');
        assert.ok(denied, 'akses harus dihentikan otomatis setelah masa aktif habis');
        assert.strictEqual(denied.code, 'SUBSCRIPTION_REQUIRED');
    });

    await test('webhook tanpa konfigurasi QRIS ditolak', async () => {
        const response = await fetch(`http://127.0.0.1:${PORT}/api/payments/webhook`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-callback-signature': 'apa-saja' },
            body: JSON.stringify({ referenceId: firstTransaction.id, status: 'paid', amount: 25000 })
        });
        assert.strictEqual(response.status, 401);
    });

    await test('webhook bertanda tangan sah hanya menandai pembayaran terdeteksi', async () => {
        const secret = 'rahasia-uji-qris';
        process.env.QRIS_WEBHOOK_SECRET = secret;
        process.env.QRIS_PROVIDER = 'penyedia-uji';
        process.env.QRIS_API_KEY = 'kunci-uji';
        process.env.QRIS_CREATE_ENDPOINT = `http://127.0.0.1:${PORT}/health`;

        const other = await session.login(PORT, privateKey, {
            id: 'google-webhook',
            email: 'webhook@gmail.com',
            name: 'Webhook'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: other.cookie,
            body: { packageId: 'PKG-P7' }
        });
        const trxId = purchase.body.transaction.id;

        const body = JSON.stringify({ referenceId: trxId, status: 'paid', amount: 25000 });
        const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
        const response = await fetch(`http://127.0.0.1:${PORT}/api/payments/webhook`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-callback-signature': `sha256=${signature}` },
            body
        });
        assert.strictEqual(response.status, 200);

        const after = await session.api(PORT, `/transactions/${trxId}`, { cookie: other.cookie });
        assert.strictEqual(after.body.transaction.status, 'MENUNGGU_KONFIRMASI');
        assert.notStrictEqual(
            (await session.api(PORT, '/subscription', { cookie: other.cookie })).body.subscription.state,
            'AKTIF',
            'webhook tidak boleh mengaktifkan paket sendiri'
        );

        // Nominal salah ditolak dan tidak mengubah status.
        const wrongBody = JSON.stringify({ referenceId: trxId, status: 'paid', amount: 1000 });
        const wrongSignature = crypto.createHmac('sha256', secret).update(wrongBody).digest('hex');
        const wrong = await fetch(`http://127.0.0.1:${PORT}/api/payments/webhook`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-callback-signature': wrongSignature },
            body: wrongBody
        });
        assert.strictEqual(wrong.status, 409);

        delete process.env.QRIS_WEBHOOK_SECRET;
        delete process.env.QRIS_PROVIDER;
        delete process.env.QRIS_API_KEY;
        delete process.env.QRIS_CREATE_ENDPOINT;
    });

    await test('log aktivitas mencatat konfirmasi dan penolakan', async () => {
        const logs = await session.api(PORT, '/admin/logs', { cookie: admin.cookie });
        const actions = logs.body.logs.map((item) => item.action);
        assert.ok(actions.includes('LOGIN_ADMIN'), 'login admin tercatat');
        assert.ok(actions.includes('KONFIRMASI_PEMBAYARAN'), 'konfirmasi tercatat');
        assert.ok(actions.includes('TOLAK_PEMBAYARAN'), 'penolakan tercatat');
        const confirmLogs = logs.body.logs.filter((item) => item.action === 'KONFIRMASI_PEMBAYARAN');
        assert.ok(confirmLogs.length >= 2, 'setiap konfirmasi tercatat');
        assert.ok(confirmLogs.every((item) => item.adminEmail === ADMIN.email));
        assert.ok(confirmLogs.some((item) => item.targetId === firstTransaction.id),
            'konfirmasi transaksi pertama harus tercatat');
    });

    await test('status langganan memakai waktu server, bukan data klien', async () => {
        const fake = subscription.statusFor('google-pembeli');
        assert.strictEqual(fake.active, true);
        const tampered = await session.api(PORT, '/subscription', { cookie: buyer.cookie });
        assert.strictEqual(tampered.body.subscription.active, true);
        assert.ok(tampered.body.subscription.remainingMs > 0);
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
    setTimeout(() => process.exit(process.exitCode || 0), 200);
}

main();
