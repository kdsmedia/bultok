// Uji payload QRIS dinamis: CRC-16/EMVCo, urutan tag, penyisipan nominal,
// deteksi manipulasi, dan gambar QR yang disajikan server.
const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const session = require('./helpers/session');
const qris = require('../lib/payments/qris-payload');

const PORT = 45884;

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

// DATA_DIR harus diarahkan sebelum lib/config dimuat, kalau tidak uji ini
// menulis ke data/ pengembangan.
session.useTempDataDir();
const config = require('../lib/config');
const STATIC_PAYLOAD = config.QRIS_PAYLOAD;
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

function body(payload) {
    return payload.replace(/6304[0-9A-F]{4}$/, '');
}

async function main() {
    console.log('Uji QRIS dinamis\n');
    await waitForServer();

    await test('CRC payload merchant asli sah (C1E4)', () => {
        assert.strictEqual(STATIC_PAYLOAD.slice(-4), 'C1E4');
        assert.strictEqual(qris.verify(STATIC_PAYLOAD).ok, true);
    });

    await test('identitas merchant dibaca dari payload', () => {
        const info = qris.merchant(STATIC_PAYLOAD);
        assert.strictEqual(info.name, 'ALTOMEDIA, Digital & Krea');
        assert.strictEqual(info.city, 'KARAWANG');
        assert.strictEqual(info.currency, '360');
    });

    await test('nominal disisipkan sebagai tag 54 dengan CRC baru yang sah', () => {
        for (const amount of [25000, 6000, 90000, 150000]) {
            const dynamic = qris.buildDynamic(STATIC_PAYLOAD, amount);
            assert.strictEqual(qris.verify(dynamic).ok, true, `CRC salah untuk ${amount}`);
            assert.notStrictEqual(dynamic, STATIC_PAYLOAD, 'payload harus berubah');

            const fields = qris.parseTlv(body(dynamic));
            const amountTag = fields.find((field) => field.tag === '54');
            assert.strictEqual(amountTag.value, String(amount));

            // tepat satu tag 54, dan tag 6304 hanya muncul di akhir
            assert.strictEqual(fields.filter((field) => field.tag === '54').length, 1);
            assert.ok(!body(dynamic).includes('6304'), 'tag 6304 tidak boleh dobel');
        }
    });

    await test('urutan tag tetap menaik setelah nominal disisipkan', () => {
        const dynamic = qris.buildDynamic(STATIC_PAYLOAD, 25000);
        const tags = qris.parseTlv(body(dynamic)).map((field) => Number(field.tag));
        const sorted = [...tags].sort((a, b) => a - b);
        assert.deepStrictEqual(tags, sorted, 'tag harus berurutan naik');

        const index54 = tags.indexOf(54);
        assert.ok(tags.indexOf(53) < index54, 'tag 54 harus setelah mata uang (53)');
        assert.ok(index54 < tags.indexOf(58), 'tag 54 harus sebelum negara (58)');
    });

    await test('payload yang diubah tanpa menghitung ulang CRC ditolak', () => {
        const dynamic = qris.buildDynamic(STATIC_PAYLOAD, 25000);
        const tampered = dynamic.replace('540525000', '540525001');
        assert.notStrictEqual(tampered, dynamic);
        const check = qris.verify(tampered);
        assert.strictEqual(check.ok, false);
        assert.ok(check.reason.includes('CRC'));
    });

    await test('nominal tidak wajar ditolak', () => {
        assert.throws(() => qris.buildDynamic(STATIC_PAYLOAD, 0), /lebih dari 0/);
        assert.throws(() => qris.buildDynamic(STATIC_PAYLOAD, -5), /lebih dari 0/);
        assert.throws(() => qris.buildDynamic(STATIC_PAYLOAD, 'abc'), /lebih dari 0/);
    });

    await test('payload rusak ditolak sebelum dipakai', () => {
        assert.strictEqual(qris.verify('bukan-qris').ok, false);
        assert.strictEqual(qris.verify('').ok, false);
        const broken = `${STATIC_PAYLOAD.slice(0, -4)}0000`;
        assert.strictEqual(qris.verify(broken).ok, false);
    });

    await test('transaksi memakai nominal dari database, bukan dari klien', async () => {
        const user = await session.login(PORT, privateKey, {
            id: 'google-qris',
            email: 'qris@gmail.com',
            name: 'Pembeli QRIS'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: user.cookie,
            body: { packageId: 'PKG-P30', amount: 1000, price: 1000 }
        });
        assert.strictEqual(purchase.status, 201);
        const payload = purchase.body.transaction.payment.qrString;
        const fields = qris.parseTlv(body(payload));
        assert.strictEqual(fields.find((field) => field.tag === '54').value, '90000');
        assert.strictEqual(purchase.body.transaction.amount, 90000);
    });

    await test('gambar QR hanya bisa diambil pemilik transaksi', async () => {
        const owner = await session.login(PORT, privateKey, {
            id: 'google-qr-owner',
            email: 'qr-owner@gmail.com',
            name: 'Pemilik QR'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: owner.cookie,
            body: { packageId: 'PKG-P7' }
        });
        const trxId = purchase.body.transaction.id;

        const own = await fetch(`http://127.0.0.1:${PORT}/api/transactions/${trxId}/qris.png`, {
            headers: { cookie: owner.cookie }
        });
        assert.strictEqual(own.status, 200);
        assert.strictEqual(own.headers.get('content-type'), 'image/png');
        const buffer = Buffer.from(await own.arrayBuffer());
        assert.ok(buffer.length > 500, 'gambar QR harus berisi data');
        assert.strictEqual(buffer.slice(1, 4).toString(), 'PNG', 'harus berkas PNG');

        const stranger = await session.login(PORT, privateKey, {
            id: 'google-qr-stranger',
            email: 'asing@gmail.com',
            name: 'Orang Asing'
        });
        const denied = await fetch(`http://127.0.0.1:${PORT}/api/transactions/${trxId}/qris.png`, {
            headers: { cookie: stranger.cookie }
        });
        assert.strictEqual(denied.status, 404, 'transaksi orang lain tidak boleh diakses');

        const anonymous = await fetch(`http://127.0.0.1:${PORT}/api/transactions/${trxId}/qris.png`);
        assert.strictEqual(anonymous.status, 401);
    });

    await test('QRIS tidak tampil untuk transaksi tanpa payload', async () => {
        const user = await session.login(PORT, privateKey, {
            id: 'google-qris-kosong',
            email: 'kosong@gmail.com',
            name: 'Kosong'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: user.cookie,
            body: { packageId: 'PKG-P7' }
        });
        const db = require('../lib/db');
        const record = db.getTransaction(purchase.body.transaction.id);
        record.payment.qrString = null;
        db.saveTransaction(record);
        const response = await fetch(
            `http://127.0.0.1:${PORT}/api/transactions/${record.id}/qris.png`,
            { headers: { cookie: user.cookie } }
        );
        assert.strictEqual(response.status, 404);
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
    setTimeout(() => process.exit(process.exitCode || 0), 200);
}

main();
