// Uji login Google BULTOK: verifikasi token di backend, sesi, kunci koneksi,
// logout, dan penjagaan panel admin.
const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const session = require('./helpers/session');

const PORT = 45881;

// Konektor TikTok palsu supaya server bisa dijalankan tanpa jaringan.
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
            // server belum siap
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('server tidak siap');
}

const PROFILE = { id: 'google-1', email: 'penonton@gmail.com', name: 'Penonton Uji' };

async function main() {
    console.log('Uji login Google dan sesi\n');
    await waitForServer();

    await test('login Google mengembalikan sesi, cookie, dan akun tersimpan', async () => {
        const result = await session.login(PORT, privateKey, PROFILE);
        assert.ok(result.cookie, 'cookie sesi tidak dipasang');
        assert.strictEqual(result.user.id, PROFILE.id);
        assert.strictEqual(result.user.email, PROFILE.email);
        assert.strictEqual(result.session.subscription.state, 'BELUM_BERLANGGANAN');
    });

    await test('identitas diambil dari token, bukan dari email yang dikirim', async () => {
        const fake = await session.login(PORT, privateKey, {
            id: 'google-lain',
            email: PROFILE.email,
            name: 'Penyusup'
        });
        assert.notStrictEqual(fake.user.id, PROFILE.id, 'email yang sama tidak boleh menyatukan akun');
        assert.strictEqual(fake.user.name, 'Penyusup');
    });

    await test('login ulang dengan akun yang sama memakai akun lama', async () => {
        const first = await session.login(PORT, privateKey, PROFILE);
        const createdAt = first.user.createdAt;
        const second = await session.login(PORT, privateKey, PROFILE);
        assert.strictEqual(second.user.createdAt, createdAt, 'akun harus sama, bukan dibuat baru');
    });

    await test('token dengan tanda tangan salah ditolak', async () => {
        const { privateKey: otherKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
        const forged = session.makeIdToken(otherKey, {
            sub: 'google-1',
            user_id: 'google-1',
            email: PROFILE.email
        });
        const result = await session.api(PORT, '/auth/google', { body: { idToken: forged } });
        assert.strictEqual(result.status, 401);
        assert.strictEqual(result.body.code, 'INVALID_TOKEN');
    });

    await test('token untuk aplikasi lain (audiens salah) ditolak', async () => {
        const token = session.makeIdToken(privateKey, {
            sub: 'google-1',
            aud: 'aplikasi-lain',
            email: PROFILE.email
        });
        const result = await session.api(PORT, '/auth/google', { body: { idToken: token } });
        assert.strictEqual(result.status, 401);
    });

    await test('token kedaluwarsa ditolak', async () => {
        const now = Math.floor(Date.now() / 1000);
        const token = session.makeIdToken(privateKey, {
            sub: 'google-1',
            email: PROFILE.email,
            iat: now - 7200,
            exp: now - 3600
        });
        const result = await session.api(PORT, '/auth/google', { body: { idToken: token } });
        assert.strictEqual(result.status, 401);
        assert.strictEqual(result.body.code, 'TOKEN_EXPIRED');
    });

    await test('tanpa token login ditolak', async () => {
        const result = await session.api(PORT, '/auth/google', { body: {} });
        assert.strictEqual(result.status, 400);
    });

    await test('/auth/me wajib sesi', async () => {
        const anonymous = await session.api(PORT, '/auth/me');
        assert.strictEqual(anonymous.status, 401);
        const logged = await session.login(PORT, privateKey, PROFILE);
        const me = await session.api(PORT, '/auth/me', { cookie: logged.cookie });
        assert.strictEqual(me.status, 200);
        assert.strictEqual(me.body.user.email, PROFILE.email);
        assert.strictEqual(me.body.via, 'session');
    });

    await test('kunci koneksi bisa dipakai sebagai kredensial', async () => {
        const logged = await session.login(PORT, privateKey, PROFILE);
        const created = await session.api(PORT, '/keys', { cookie: logged.cookie, body: { name: 'OBS' } });
        assert.strictEqual(created.status, 201);
        assert.ok(created.body.key.startsWith('blt_'), 'kunci harus berawalan blt_');

        const response = await fetch(`http://127.0.0.1:${PORT}/api/auth/me`, {
            headers: { authorization: `Bearer ${created.body.key}` }
        });
        assert.strictEqual(response.status, 200);
        const body = await response.json();
        assert.strictEqual(body.via, 'apiKey');
        assert.strictEqual(body.user.id, PROFILE.id);
    });

    await test('kunci yang dicabut tidak berlaku lagi', async () => {
        const logged = await session.login(PORT, privateKey, PROFILE);
        const created = await session.api(PORT, '/keys', { cookie: logged.cookie, body: { name: 'OBS 2' } });
        await session.api(PORT, `/keys/${created.body.record.id}`, { cookie: logged.cookie, method: 'DELETE' });
        const response = await fetch(`http://127.0.0.1:${PORT}/api/auth/me`, {
            headers: { authorization: `Bearer ${created.body.key}` }
        });
        assert.strictEqual(response.status, 401);
    });

    await test('logout mengakhiri sesi', async () => {
        const logged = await session.login(PORT, privateKey, PROFILE);
        const out = await session.api(PORT, '/auth/logout', { cookie: logged.cookie, body: {} });
        assert.strictEqual(out.status, 200);
        const me = await session.api(PORT, '/auth/me', { cookie: logged.cookie });
        assert.strictEqual(me.status, 401);
    });

    await test('panel admin hanya untuk akun administrator', async () => {
        const user = await session.login(PORT, privateKey, PROFILE);
        const denied = await session.api(PORT, '/admin/overview', { cookie: user.cookie });
        assert.strictEqual(denied.status, 403);
        assert.strictEqual(denied.body.code, 'ADMIN_ONLY');

        const admin = await session.login(PORT, privateKey, session.ADMIN);
        const allowed = await session.api(PORT, '/admin/overview', { cookie: admin.cookie });
        assert.strictEqual(allowed.status, 200);
    });

    await test('hanya appsidhanie@gmail.com yang diakui sebagai administrator', () => {
        const config = require('../lib/config');
        assert.strictEqual(config.isAdminEmail('appsidhanie@gmail.com'), true);
        assert.strictEqual(config.isAdminEmail('appsidhanieofficial@gmail.com'), false,
            'akun lain tidak boleh dianggap admin');
        assert.strictEqual(config.isAdminEmail('pengguna@gmail.com'), false);
        assert.strictEqual(config.isAdminEmail(''), false);
        assert.strictEqual(config.ADMIN_EMAILS.length, 1, 'hanya satu akun administrator');
    });

    await test('dashboard pengguna tersedia dan alamat lama dialihkan', async () => {
        const page = await fetch(`http://127.0.0.1:${PORT}/dashboard.html`);
        assert.strictEqual(page.status, 200);
        const html = await page.text();
        assert.ok(html.includes('Dashboard'), 'halaman harus berjudul Dashboard');
        assert.ok(html.includes('/app/client.js'), 'aset bersama harus dimuat');
        assert.ok(html.includes('user-scalable=no'), 'zoom halaman harus dikunci');
        assert.ok(html.includes('SID.lockZoom()'), 'pengunci zoom harus dipanggil');
        // Tautan admin hanya dirender untuk administrator, bukan untuk semua pengguna.
        assert.strictEqual((html.match(/href="\/admin\.html"/g) || []).length, 1, 'tautan admin muncul sekali');
        assert.ok(html.includes('user.admin ? \'<a class="sid-btn ghost sm" href="/admin.html">Admin Panel</a>\' : \'\''),
            'tautan admin harus berada di dalam kondisi user.admin');
        assert.ok(html.includes('id="games"'), 'blok game interaktif harus tersedia di dashboard');
        assert.strictEqual((html.match(/icon: '/g) || []).length, 5, 'lima minicard game beremoji harus terdaftar');
        assert.ok(html.includes('/games/bubble-256.png'), 'kartu Bubble memakai thumbnail');
        assert.ok(html.includes("href: '/index.html'"), 'kartu Bubble menautkan aplikasi BULTOK');
        assert.ok(/\.plans\s*\{[^}]*repeat\(3,/.test(html), 'kartu paket harus tiga kolom tetap');
        assert.ok(/\.games\s*\{[^}]*repeat\(3,/.test(html), 'kartu game harus tiga kolom tetap');

        const legacy = await fetch(`http://127.0.0.1:${PORT}/paket.html`, { redirect: 'manual' });
        assert.strictEqual(legacy.status, 301);
        assert.strictEqual(legacy.headers.get('location'), '/dashboard.html');
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
    setTimeout(() => process.exit(process.exitCode || 0), 150);
}

main();
