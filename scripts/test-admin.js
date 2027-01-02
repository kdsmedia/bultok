// Uji Admin Panel BULTOK: daftar pengguna, kelola paket, kelola API key,
// filter/pencarian transaksi, detail transaksi, dan penjagaan hak akses.
const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const session = require('./helpers/session');

const PORT = 45883;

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

async function main() {
    console.log('Uji Admin Panel BULTOK\n');
    await waitForServer();

    const admin = await session.login(PORT, privateKey, session.ADMIN);
    const user = await session.login(PORT, privateKey, {
        id: 'google-panel-user',
        email: 'paneluser@gmail.com',
        name: 'Panel User'
    });

    await test('pengguna biasa ditolak di seluruh rute admin', async () => {
        const routes = [
            ['/admin/overview', 'GET'],
            ['/admin/users', 'GET'],
            ['/admin/packages', 'GET'],
            ['/admin/api-keys', 'GET'],
            ['/admin/transactions', 'GET'],
            ['/admin/logs', 'GET']
        ];
        for (const [route, method] of routes) {
            const result = await session.api(PORT, route, { cookie: user.cookie, method });
            assert.strictEqual(result.status, 403, `${route} harus 403 untuk non-admin`);
        }
    });

    await test('ringkasan admin menghitung pengguna, transaksi, dan pendapatan', async () => {
        const purchase = await session.api(PORT, '/transactions', {
            cookie: user.cookie,
            body: { packageId: 'PKG-P30' }
        });
        await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        const overview = await session.api(PORT, '/admin/overview', { cookie: admin.cookie });
        assert.strictEqual(overview.status, 200);
        assert.ok(overview.body.users >= 2);
        assert.strictEqual(overview.body.transactions, 1);
        assert.strictEqual(overview.body.revenue, 90000);
        assert.strictEqual(overview.body.payments.configured, true);
        assert.strictEqual(overview.body.payments.mode, 'local');
    });

    await test('daftar pengguna menampilkan status paket dan bisa dicari', async () => {
        const all = await session.api(PORT, '/admin/users', { cookie: admin.cookie });
        assert.strictEqual(all.status, 200);
        const target = all.body.users.find((item) => item.email === 'paneluser@gmail.com');
        assert.ok(target, 'pengguna harus terdaftar');
        assert.strictEqual(target.subscription.state, 'AKTIF');
        assert.strictEqual(target.admin, false);

        const search = await session.api(PORT, '/admin/users?q=paneluser', { cookie: admin.cookie });
        assert.strictEqual(search.body.users.length, 1);

        const adminRow = all.body.users.find((item) => item.email === session.ADMIN.email);
        assert.strictEqual(adminRow.admin, true);
    });

    await test('admin bisa menambah paket dan paket itu langsung muncul di halaman pembelian', async () => {
        const created = await session.api(PORT, '/admin/packages', {
            cookie: admin.cookie,
            body: { name: 'PAKET 4 - 60 HARI', days: 60, price: 150000 }
        });
        assert.strictEqual(created.status, 201);
        assert.strictEqual(created.body.package.days, 60);

        const publicList = await session.api(PORT, '/packages');
        const found = publicList.body.packages.find((item) => item.id === created.body.package.id);
        assert.ok(found, 'paket baru harus tampil di halaman pembelian');
        assert.strictEqual(found.price, 150000);
    });

    await test('validasi paket menolak data tidak masuk akal', async () => {
        const bad = await session.api(PORT, '/admin/packages', {
            cookie: admin.cookie,
            body: { name: '', days: 0, price: -1 }
        });
        assert.strictEqual(bad.status, 400);
        assert.strictEqual(bad.body.code, 'INVALID_PACKAGE');
    });

    await test('perubahan harga paket langsung dipakai transaksi berikutnya', async () => {
        const updated = await session.api(PORT, '/admin/packages/PKG-P15', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { price: 7000 }
        });
        assert.strictEqual(updated.status, 200);
        const purchase = await session.api(PORT, '/transactions', {
            cookie: user.cookie,
            body: { packageId: 'PKG-P15' }
        });
        assert.strictEqual(purchase.body.transaction.amount, 7000);

        await session.api(PORT, '/admin/packages/PKG-P15', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { price: 60000 }
        });
    });

    await test('filter status dan pencarian transaksi bekerja', async () => {
        const byStatus = await session.api(PORT, '/admin/transactions?status=MENUNGGU_PEMBAYARAN', {
            cookie: admin.cookie
        });
        assert.ok(byStatus.body.transactions.length >= 1);
        assert.ok(byStatus.body.transactions.every((item) => item.status === 'MENUNGGU_PEMBAYARAN'));

        const byEmail = await session.api(PORT, '/admin/transactions?q=paneluser', { cookie: admin.cookie });
        assert.ok(byEmail.body.transactions.length >= 1);
        assert.ok(byEmail.body.transactions.every((item) => item.buyer.email === 'paneluser@gmail.com'));

        const byId = await session.api(PORT, `/admin/transactions?q=${byStatus.body.transactions[0].id}`, {
            cookie: admin.cookie
        });
        assert.strictEqual(byId.body.transactions.length, 1);
    });

    await test('detail transaksi memuat identitas, paket, pembayaran, dan verifikasi', async () => {
        const list = await session.api(PORT, '/admin/transactions', { cookie: admin.cookie });
        const confirmed = list.body.transactions.find((item) => item.status === 'BERHASIL');
        const detail = await session.api(PORT, `/admin/transactions/${confirmed.id}`, { cookie: admin.cookie });
        assert.strictEqual(detail.status, 200);
        const item = detail.body.transaction;
        assert.strictEqual(item.buyer.email, 'paneluser@gmail.com');
        assert.strictEqual(item.packageDays, 30);
        assert.strictEqual(item.amount, 90000);
        assert.strictEqual(item.verification.state, 'DISETUJUI');
        assert.strictEqual(item.verification.adminEmail, session.ADMIN.email);
        assert.ok(item.subscription.endsAt, 'masa aktif tercatat di transaksi');
        assert.ok(Array.isArray(item.history) && item.history.length >= 2, 'riwayat status tersimpan');
    });

    await test('admin bisa menerbitkan dan mencabut API key milik pengguna', async () => {
        const users = await session.api(PORT, '/admin/users?q=paneluser', { cookie: admin.cookie });
        const target = users.body.users[0];

        const created = await session.api(PORT, '/admin/api-keys', {
            cookie: admin.cookie,
            body: { uid: target.id, name: 'OBS studio' }
        });
        assert.strictEqual(created.status, 201);
        assert.ok(created.body.key.startsWith('blt_'));

        const list = await session.api(PORT, '/admin/api-keys', { cookie: admin.cookie });
        const row = list.body.keys.find((item) => item.id === created.body.record.id);
        assert.ok(row, 'kunci harus terdaftar');
        assert.strictEqual(row.owner.email, 'paneluser@gmail.com');
        assert.ok(!JSON.stringify(list.body).includes(created.body.key), 'kunci penuh tidak boleh disimpan/ditampilkan lagi');

        await session.api(PORT, `/admin/api-keys/${created.body.record.id}`, {
            cookie: admin.cookie,
            method: 'DELETE'
        });
        const response = await fetch(`http://127.0.0.1:${PORT}/api/auth/me`, {
            headers: { authorization: `Bearer ${created.body.key}` }
        });
        assert.strictEqual(response.status, 401, 'kunci yang dicabut tidak boleh berlaku');
    });

    await test('admin tidak bisa menerbitkan kunci untuk pengguna yang tidak ada', async () => {
        const result = await session.api(PORT, '/admin/api-keys', {
            cookie: admin.cookie,
            body: { uid: 'tidak-ada', name: 'x' }
        });
        assert.strictEqual(result.status, 404);
    });

    await test('log mencatat perubahan paket dan aktivitas admin lain', async () => {
        const logs = await session.api(PORT, '/admin/logs?limit=100', { cookie: admin.cookie });
        const actions = logs.body.logs.map((item) => item.action);
        assert.ok(actions.includes('TAMBAH_PAKET'));
        assert.ok(actions.includes('UBAH_PAKET'));
        assert.ok(actions.includes('BUAT_API_KEY'));
        assert.ok(actions.includes('CABUT_API_KEY'));
        // Penolakan akses admin dicatat atas nama akun yang mencoba, bukan admin.
        const byAdmin = logs.body.logs.filter((item) => item.action !== 'AKSES_ADMIN_DITOLAK');
        assert.ok(byAdmin.every((item) => item.adminEmail === session.ADMIN.email));
        assert.ok(logs.body.logs.some((item) => item.action === 'AKSES_ADMIN_DITOLAK'),
            'percobaan akses non-admin harus tercatat');
    });

    await test('pengguna biasa tidak bisa mengubah paket', async () => {
        const denied = await session.api(PORT, '/admin/packages/PKG-P7', {
            cookie: user.cookie,
            method: 'PATCH',
            body: { price: 1000 }
        });
        assert.strictEqual(denied.status, 403);
        const check = await session.api(PORT, '/packages');
        assert.strictEqual(check.body.packages.find((item) => item.id === 'PKG-P7').price, 25000);
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
    setTimeout(() => process.exit(process.exitCode || 0), 200);
}

main();
