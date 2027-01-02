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

    await test('halaman admin ditolak untuk pengguna biasa dan tamu', async () => {
        const open = async (cookie) => {
            const response = await fetch(`http://127.0.0.1:${PORT}/admin.html`, {
                redirect: 'manual',
                headers: cookie ? { cookie } : {}
            });
            return { status: response.status, location: response.headers.get('location') };
        };

        const guest = await open(null);
        assert.strictEqual(guest.status, 302);
        assert.strictEqual(guest.location, '/login.html');

        const biasa = await open(user.cookie);
        assert.strictEqual(biasa.status, 302);
        assert.strictEqual(biasa.location, '/dashboard.html');

        const owner = await open(admin.cookie);
        assert.strictEqual(owner.status, 200);
    });

    await test('akun selain appsidhanie@gmail.com tidak mendapat hak admin sama sekali', async () => {
        const lain = await session.login(PORT, privateKey, {
            id: 'google-panel-lain',
            email: 'appsidhanieofficial@gmail.com',
            name: 'Akun Lain'
        });
        const me = await session.api(PORT, '/auth/me', { cookie: lain.cookie });
        assert.strictEqual(me.status, 200);
        assert.strictEqual(me.body.user.admin, false, 'akun lain bukan administrator');

        const page = await fetch(`http://127.0.0.1:${PORT}/admin.html`, {
            redirect: 'manual',
            headers: { cookie: lain.cookie }
        });
        assert.strictEqual(page.status, 302);
        assert.strictEqual(page.headers.get('location'), '/dashboard.html');

        const denied = await session.api(PORT, '/admin/overview', { cookie: lain.cookie });
        assert.strictEqual(denied.status, 403);

        const owner = await session.api(PORT, '/auth/me', { cookie: admin.cookie });
        assert.strictEqual(owner.body.user.admin, true, 'appsidhanie@gmail.com tetap admin');
    });

    await test('dashboard hanya menampilkan tautan admin untuk administrator', async () => {
        const html = await (await fetch(`http://127.0.0.1:${PORT}/dashboard.html`)).text();
        assert.ok(html.includes("href=\"/admin.html\""), 'tautan admin harus ada di markup');
        assert.ok(html.includes('user.admin ?'), 'tautan admin harus bersyarat admin');
    });

    await test('kunci API sistem: tambah, ubah, hapus, dan nilainya tidak pernah dikirim balik', async () => {
        const empty = await session.api(PORT, '/admin/system-key', { cookie: admin.cookie });
        assert.strictEqual(empty.status, 200);
        assert.strictEqual(empty.body.key.status, 'BELUM_ADA');

        const tooShort = await session.api(PORT, '/admin/system-key', {
            cookie: admin.cookie,
            body: { value: 'pendek' }
        });
        assert.strictEqual(tooShort.status, 400);

        const withSpace = await session.api(PORT, '/admin/system-key', {
            cookie: admin.cookie,
            body: { value: 'kunci dengan spasi di tengah' }
        });
        assert.strictEqual(withSpace.status, 400);

        const first = 'uji-kunci-sistem-pertama-0123456789';
        const created = await session.api(PORT, '/admin/system-key', {
            cookie: admin.cookie,
            body: { value: first }
        });
        assert.strictEqual(created.status, 201);
        assert.strictEqual(created.body.key.status, 'AKTIF');
        assert.ok(created.body.key.masked.startsWith('uji-'));
        assert.ok(!JSON.stringify(created.body).includes(first), 'nilai kunci tidak boleh dikirim balik');

        const again = await session.api(PORT, '/admin/system-key', {
            cookie: admin.cookie,
            body: { value: first }
        });
        assert.strictEqual(again.status, 409, 'tambah dua kali harus ditolak');

        const read = await session.api(PORT, '/admin/system-key', { cookie: admin.cookie });
        assert.ok(!JSON.stringify(read.body).includes(first));
        assert.strictEqual(read.body.key.value, undefined);
        assert.strictEqual(read.body.key.status, 'AKTIF');

        const match = await session.api(PORT, '/admin/system-key/verify', {
            cookie: admin.cookie,
            body: { value: first }
        });
        assert.strictEqual(match.body.match, true);
        const wrong = await session.api(PORT, '/admin/system-key/verify', {
            cookie: admin.cookie,
            body: { value: 'bukan-kunci-yang-benar-0123456789' }
        });
        assert.strictEqual(wrong.body.match, false);

        const second = 'uji-kunci-sistem-kedua-9876543210';
        const changed = await session.api(PORT, '/admin/system-key', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { value: second }
        });
        assert.strictEqual(changed.status, 200);
        assert.strictEqual(changed.body.key.status, 'AKTIF');
        assert.ok(changed.body.key.masked.endsWith('3210'));

        const oldMatch = await session.api(PORT, '/admin/system-key/verify', {
            cookie: admin.cookie,
            body: { value: first }
        });
        assert.strictEqual(oldMatch.body.match, false, 'kunci lama tidak boleh berlaku lagi');
        const newMatch = await session.api(PORT, '/admin/system-key/verify', {
            cookie: admin.cookie,
            body: { value: second }
        });
        assert.strictEqual(newMatch.body.match, true);

        const logs = await session.api(PORT, '/admin/logs?limit=200', { cookie: admin.cookie });
        const actions = logs.body.logs.map((item) => item.action);
        assert.ok(actions.includes('TAMBAH_API_KEY_SISTEM'));
        assert.ok(actions.includes('UBAH_API_KEY_SISTEM'));
        assert.ok(!JSON.stringify(logs.body).includes(first), 'nilai kunci tidak boleh masuk log');
        assert.ok(!JSON.stringify(logs.body).includes(second), 'nilai kunci tidak boleh masuk log');

        const removed = await session.api(PORT, '/admin/system-key', {
            cookie: admin.cookie,
            method: 'DELETE'
        });
        assert.strictEqual(removed.status, 200);
        const afterDelete = await session.api(PORT, '/admin/system-key', { cookie: admin.cookie });
        assert.strictEqual(afterDelete.body.key.status, 'BELUM_ADA');
        const logsAfter = await session.api(PORT, '/admin/logs?limit=200', { cookie: admin.cookie });
        assert.ok(logsAfter.body.logs.map((item) => item.action).includes('HAPUS_API_KEY_SISTEM'));
    });

    await test('pengguna biasa ditolak di rute kunci API sistem dan pengelolaan pengguna', async () => {
        const attempts = [
            ['/admin/system-key', 'GET'],
            ['/admin/system-key', 'POST'],
            ['/admin/system-key', 'PATCH'],
            ['/admin/system-key', 'DELETE'],
            [`/admin/users/${user.body ? user.body.user.id : 'x'}`, 'PATCH']
        ];
        for (const [route, method] of attempts) {
            const result = await session.api(PORT, route, {
                cookie: user.cookie,
                method,
                body: method === 'GET' || method === 'DELETE' ? undefined : { value: 'kunci-palsu-0123456789', active: false }
            });
            assert.strictEqual(result.status, 403, `${method} ${route} harus 403 untuk non-admin`);
        }
    });

    await test('admin bisa membuka detail pengguna sesuai ID yang dipilih', async () => {
        const list = await session.api(PORT, '/admin/users?q=paneluser', { cookie: admin.cookie });
        const target = list.body.users[0];
        assert.ok(target.createdAt, 'tanggal pendaftaran harus ada');
        assert.strictEqual(target.active, true);
        const detail = await session.api(PORT, `/admin/users/${target.id}`, { cookie: admin.cookie });
        assert.strictEqual(detail.status, 200);
        assert.strictEqual(detail.body.user.email, 'paneluser@gmail.com');
        assert.strictEqual(detail.body.subscription.state, 'AKTIF');
        assert.ok(Array.isArray(detail.body.transactions));
        assert.ok(detail.body.transactions.length >= 1);

        const missing = await session.api(PORT, '/admin/users/tidak-ada', { cookie: admin.cookie });
        assert.strictEqual(missing.status, 404);
    });

    await test('admin bisa menonaktifkan lalu mengaktifkan kembali akun pengguna', async () => {
        const list = await session.api(PORT, '/admin/users?q=paneluser', { cookie: admin.cookie });
        const target = list.body.users[0];

        const off = await session.api(PORT, `/admin/users/${target.id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: false }
        });
        assert.strictEqual(off.status, 200);
        assert.strictEqual(off.body.user.active, false);

        const blocked = await session.api(PORT, '/auth/me', { cookie: user.cookie });
        assert.strictEqual(blocked.status, 403);
        assert.strictEqual(blocked.body.code, 'ACCOUNT_DISABLED');

        const relogin = await session.api(PORT, '/auth/google', {
            body: { idToken: session.makeIdToken(privateKey, { sub: target.id, email: target.email, name: target.name }) }
        });
        assert.strictEqual(relogin.status, 403, 'akun nonaktif tidak boleh bisa login');

        const on = await session.api(PORT, `/admin/users/${target.id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: true }
        });
        assert.strictEqual(on.status, 200);
        assert.strictEqual(on.body.user.active, true);
        const me = await session.api(PORT, '/auth/me', { cookie: user.cookie });
        assert.strictEqual(me.status, 200);

        const logs = await session.api(PORT, '/admin/logs?limit=200', { cookie: admin.cookie });
        const actions = logs.body.logs.map((item) => item.action);
        assert.ok(actions.includes('NONAKTIFKAN_PENGGUNA'));
        assert.ok(actions.includes('AKTIFKAN_PENGGUNA'));
    });

    await test('akun administrator tidak bisa dinonaktifkan lewat pengelolaan pengguna', async () => {
        const list = await session.api(PORT, '/admin/users', { cookie: admin.cookie });
        const adminRow = list.body.users.find((item) => item.email === session.ADMIN.email);
        const result = await session.api(PORT, `/admin/users/${adminRow.id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: false }
        });
        assert.strictEqual(result.status, 409);
        assert.strictEqual(result.body.code, 'ADMIN_PROTECTED');
    });

    await test('admin bisa menetapkan paket ke pengguna dan masa aktifnya terhitung', async () => {
        const fresh = await session.login(PORT, privateKey, {
            id: 'google-panel-hadiah',
            email: 'panelhadiah@gmail.com',
            name: 'Panel Hadiah'
        });
        const before = await session.api(PORT, '/auth/me', { cookie: fresh.cookie });
        assert.strictEqual(before.body.subscription.active, false);

        const granted = await session.api(PORT, `/admin/users/${before.body.user.id}/package`, {
            cookie: admin.cookie,
            body: { packageId: 'PKG-P15' }
        });
        assert.strictEqual(granted.status, 201);
        assert.strictEqual(granted.body.subscription.state, 'AKTIF');
        assert.strictEqual(granted.body.transaction.status, 'BERHASIL');
        assert.strictEqual(granted.body.transaction.method, 'ADMIN');

        const after = await session.api(PORT, '/auth/me', { cookie: fresh.cookie });
        assert.strictEqual(after.body.subscription.active, true);
        assert.strictEqual(after.body.subscription.package.days, 15);

        const logs = await session.api(PORT, '/admin/logs?limit=200', { cookie: admin.cookie });
        assert.ok(logs.body.logs.map((item) => item.action).includes('UBAH_PAKET_PENGGUNA'));

        const unknown = await session.api(PORT, `/admin/users/${before.body.user.id}/package`, {
            cookie: admin.cookie,
            body: { packageId: 'PKG-TIDAK-ADA' }
        });
        assert.strictEqual(unknown.status, 404);
    });

    await test('edit paket menyimpan nama, durasi, dan harga baru', async () => {
        const before = await session.api(PORT, '/admin/packages', { cookie: admin.cookie });
        const target = before.body.packages.find((item) => item.id === 'PKG-P7');
        const updated = await session.api(PORT, '/admin/packages/PKG-P7', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { name: 'PAKET 1 - 7 HARI', days: 7, price: 27500 }
        });
        assert.strictEqual(updated.status, 200);
        assert.strictEqual(updated.body.package.price, 27500);

        const reload = await session.api(PORT, '/admin/packages', { cookie: admin.cookie });
        const saved = reload.body.packages.find((item) => item.id === 'PKG-P7');
        assert.strictEqual(saved.name, 'PAKET 1 - 7 HARI');
        assert.strictEqual(saved.days, 7);
        assert.strictEqual(saved.price, 27500);

        const publicList = await session.api(PORT, '/packages');
        assert.strictEqual(publicList.body.packages.find((item) => item.id === 'PKG-P7').price, 27500);

        const badDays = await session.api(PORT, '/admin/packages/PKG-P7', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { days: 0 }
        });
        assert.strictEqual(badDays.status, 400);
        const badPrice = await session.api(PORT, '/admin/packages/PKG-P7', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { price: -5 }
        });
        assert.strictEqual(badPrice.status, 400);

        const unchanged = await session.api(PORT, '/admin/packages', { cookie: admin.cookie });
        const stillSaved = unchanged.body.packages.find((item) => item.id === 'PKG-P7');
        assert.strictEqual(stillSaved.price, 27500, 'nilai lama harus tetap utuh saat validasi gagal');

        await session.api(PORT, '/admin/packages/PKG-P7', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { name: target.name, days: target.days, price: target.price }
        });
    });

    await test('paket OFF tidak bisa dibeli, tetapi langganan lama tetap berjalan', async () => {
        const pembeli = await session.login(PORT, privateKey, {
            id: 'google-panel-off',
            email: 'paneloff@gmail.com',
            name: 'Panel Off'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: pembeli.cookie,
            body: { packageId: 'PKG-P7' }
        });
        assert.strictEqual(purchase.status, 201);
        await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        const activeBefore = await session.api(PORT, '/auth/me', { cookie: pembeli.cookie });
        assert.strictEqual(activeBefore.body.subscription.active, true);
        const endsBefore = activeBefore.body.subscription.endsAt;

        const off = await session.api(PORT, '/admin/packages/PKG-P7', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: false }
        });
        assert.strictEqual(off.status, 200);
        assert.strictEqual(off.body.package.active, false);

        const publicList = await session.api(PORT, '/packages');
        assert.ok(!publicList.body.packages.some((item) => item.id === 'PKG-P7'), 'paket OFF tidak boleh tampil');

        const blocked = await session.api(PORT, '/transactions', {
            cookie: pembeli.cookie,
            body: { packageId: 'PKG-P7' }
        });
        assert.strictEqual(blocked.status, 409);
        assert.strictEqual(blocked.body.code, 'PACKAGE_INACTIVE');

        const stillActive = await session.api(PORT, '/auth/me', { cookie: pembeli.cookie });
        assert.strictEqual(stillActive.body.subscription.active, true, 'langganan lama tidak boleh hilang');
        assert.strictEqual(stillActive.body.subscription.endsAt, endsBefore);

        const on = await session.api(PORT, '/admin/packages/PKG-P7', {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: true }
        });
        assert.strictEqual(on.status, 200);
        const back = await session.api(PORT, '/packages');
        assert.ok(back.body.packages.some((item) => item.id === 'PKG-P7'), 'paket ON harus tampil lagi');
    });

    await test('ringkasan menyertakan rincian status dan jumlah paket yang dipakai panel', async () => {
        const overview = await session.api(PORT, '/admin/overview', { cookie: admin.cookie });
        assert.strictEqual(overview.status, 200);
        assert.ok(Number.isInteger(overview.body.packages), 'jumlah paket harus tersedia');
        assert.ok(overview.body.statusCounts && typeof overview.body.statusCounts === 'object',
            'rincian status transaksi harus tersedia');
        assert.strictEqual(overview.body.statusCounts.BERHASIL >= 1, true, 'transaksi berhasil terhitung');
        assert.ok(overview.body.payments.mode, 'mode QRIS harus bisa ditampilkan panel');
        assert.ok(Array.isArray(overview.body.payments.missingFields), 'kolom QRIS yang belum terisi harus tersedia');
    });

    await test('konfirmasi pembayaran menyimpan catatan admin pada transaksi', async () => {
        const pembeli = await session.login(PORT, privateKey, {
            id: 'google-panel-catatan',
            email: 'panelcatatan@gmail.com',
            name: 'Panel Catatan'
        });
        const purchase = await session.api(PORT, '/transactions', {
            cookie: pembeli.cookie,
            body: { packageId: 'PKG-P30' }
        });
        assert.strictEqual(purchase.status, 201);
        const note = 'Dana sudah masuk rekening merchant.';
        const confirmed = await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/confirm`, {
            cookie: admin.cookie,
            body: { note }
        });
        assert.strictEqual(confirmed.status, 200);
        assert.strictEqual(confirmed.body.transaction.verification.note, note);
        assert.ok(confirmed.body.transaction.subscription.startedAt, 'periode langganan tampil di detail');
        assert.ok(confirmed.body.transaction.history.some((step) => step.note === note),
            'catatan ikut tercatat di riwayat status');

        const detail = await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}`, { cookie: admin.cookie });
        assert.strictEqual(detail.body.transaction.verification.note, note, 'catatan tersimpan di berkas');
    });

    await test('urutan paket bisa diatur admin dan langsung dipakai daftar paket', async () => {
        const created = await session.api(PORT, '/admin/packages', {
            cookie: admin.cookie,
            body: { name: 'PAKET UJI URUTAN', days: 3, price: 5000, sort: 0 }
        });
        assert.strictEqual(created.status, 201);
        assert.strictEqual(created.body.package.sort, 0);

        const list = await session.api(PORT, '/admin/packages', { cookie: admin.cookie });
        assert.strictEqual(list.body.packages[0].id, created.body.package.id, 'urutan 0 tampil paling depan');

        const moved = await session.api(PORT, `/admin/packages/${created.body.package.id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { sort: 99 }
        });
        assert.strictEqual(moved.status, 200);
        const after = await session.api(PORT, '/admin/packages', { cookie: admin.cookie });
        assert.notStrictEqual(after.body.packages[0].id, created.body.package.id);

        await session.api(PORT, `/admin/packages/${created.body.package.id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { active: false }
        });
    });

    await test('admin bisa mengubah nama tampilan dan catatan pengguna', async () => {
        const target = await session.login(PORT, privateKey, {
            id: 'google-panel-edit',
            email: 'paneledit@gmail.com',
            name: 'Nama Google'
        });
        const id = target.user.id;

        const patched = await session.api(PORT, `/admin/users/${id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { nameOverride: 'Nama Panggilan', note: 'pelanggan VIP' }
        });
        assert.strictEqual(patched.status, 200);
        assert.strictEqual(patched.body.user.name, 'Nama Panggilan');
        assert.strictEqual(patched.body.user.note, 'pelanggan VIP');

        const list = await session.api(PORT, '/admin/users?q=paneledit', { cookie: admin.cookie });
        assert.strictEqual(list.body.users[0].name, 'Nama Panggilan', 'nama baru tampil di daftar');

        const again = await session.login(PORT, privateKey, {
            id,
            email: 'paneledit@gmail.com',
            name: 'Nama Google'
        });
        const me = await session.api(PORT, '/auth/me', { cookie: again.cookie });
        assert.strictEqual(me.body.user.name, 'Nama Panggilan', 'login ulang tidak menimpa nama dari panel');
        assert.strictEqual(me.body.user.note, undefined, 'catatan admin tidak dikirim ke pengguna');

        const cleared = await session.api(PORT, `/admin/users/${id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: { nameOverride: '' }
        });
        assert.strictEqual(cleared.body.user.name, 'Nama Google', 'kosongkan nama berarti kembali ke nama Google');

        const empty = await session.api(PORT, `/admin/users/${id}`, {
            cookie: admin.cookie,
            method: 'PATCH',
            body: {}
        });
        assert.strictEqual(empty.status, 400);

        const logs = await session.api(PORT, '/admin/logs?limit=200', { cookie: admin.cookie });
        assert.ok(logs.body.logs.some((item) => item.action === 'UBAH_PENGGUNA'), 'perubahan profil tercatat di log');
    });

    await test('admin bisa menghapus akun: sesi putus, kunci dicabut, transaksi tetap', async () => {
        const victim = await session.login(PORT, privateKey, {
            id: 'google-panel-hapus',
            email: 'panelhapus@gmail.com',
            name: 'Panel Hapus'
        });
        const id = victim.user.id;
        const purchase = await session.api(PORT, '/transactions', {
            cookie: victim.cookie,
            body: { packageId: 'PKG-P7' }
        });
        assert.strictEqual(purchase.status, 201);
        const key = await session.api(PORT, '/admin/api-keys', {
            cookie: admin.cookie,
            body: { uid: id, name: 'OBS hapus' }
        });
        assert.strictEqual(key.status, 201);

        const removed = await session.api(PORT, `/admin/users/${id}`, {
            cookie: admin.cookie,
            method: 'DELETE'
        });
        assert.strictEqual(removed.status, 200);
        assert.strictEqual(removed.body.ok, true);
        assert.strictEqual(removed.body.revokedKeys, 1, 'kunci OBS pengguna dicabut');

        const list = await session.api(PORT, '/admin/users?q=panelhapus', { cookie: admin.cookie });
        assert.strictEqual(list.body.users.length, 0, 'akun terhapus tidak tampil di daftar');

        const detail = await session.api(PORT, `/admin/users/${id}`, { cookie: admin.cookie });
        assert.strictEqual(detail.status, 404);

        const sessionCheck = await session.api(PORT, '/auth/me', { cookie: victim.cookie });
        assert.strictEqual(sessionCheck.status, 401, 'sesi lama langsung diputus saat akun dihapus');
        assert.strictEqual(sessionCheck.body.code, 'AUTH_REQUIRED');

        const relogin = await session.api(PORT, '/auth/google', {
            body: { idToken: session.makeIdToken(privateKey, { sub: id, email: 'panelhapus@gmail.com', name: 'Panel Hapus' }) }
        });
        assert.strictEqual(relogin.status, 403, 'akun terhapus tidak bisa login lagi');
        assert.strictEqual(relogin.body.code, 'ACCOUNT_DELETED');

        const revokedKey = await fetch(`http://127.0.0.1:${PORT}/api/auth/me`, {
            headers: { authorization: `Bearer ${key.body.key}` }
        });
        assert.strictEqual(revokedKey.status, 401, 'kunci OBS yang dicabut tidak berlaku');

        const trx = await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}`, {
            cookie: admin.cookie
        });
        assert.strictEqual(trx.status, 200, 'riwayat transaksi tetap tersimpan untuk pembukuan');

        const logs = await session.api(PORT, '/admin/logs?limit=200', { cookie: admin.cookie });
        assert.ok(logs.body.logs.some((item) => item.action === 'HAPUS_PENGGUNA'));
    });

    await test('akun administrator tidak bisa dihapus dan non-admin ditolak', async () => {
        const list = await session.api(PORT, '/admin/users', { cookie: admin.cookie });
        const adminRow = list.body.users.find((item) => item.email === session.ADMIN.email);
        const protectedUser = await session.api(PORT, `/admin/users/${adminRow.id}`, {
            cookie: admin.cookie,
            method: 'DELETE'
        });
        assert.strictEqual(protectedUser.status, 409);
        assert.strictEqual(protectedUser.body.code, 'ADMIN_PROTECTED');

        const target = list.body.users.find((item) => item.email === 'paneluser@gmail.com');
        const denied = await session.api(PORT, `/admin/users/${target.id}`, {
            cookie: user.cookie,
            method: 'DELETE'
        });
        assert.strictEqual(denied.status, 403);
        const still = await session.api(PORT, '/admin/users?q=paneluser', { cookie: admin.cookie });
        assert.strictEqual(still.body.users.length, 1, 'penolakan tidak boleh menghapus akun');
    });

    await test('perubahan tetap tersimpan setelah data dibaca ulang dari berkas', async () => {
        const db = require('../lib/db');
        const stored = db.getPackage('PKG-P30');
        assert.ok(stored, 'paket 30 hari harus ada di database');
        assert.strictEqual(stored.days, 30);
        const users = db.listUsers();
        const pembeli = users.find((item) => item.email === 'paneloff@gmail.com');
        assert.strictEqual(pembeli.active, true);
        assert.ok(db.readSystemKey() === null, 'kunci sistem sudah dihapus pada uji sebelumnya');
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
    setTimeout(() => process.exit(process.exitCode || 0), 200);
}

main();
