// Uji kartu game di dashboard dan sumber data gerbangnya: aplikasi BULTOK
// (index.html) hanya boleh terbuka untuk akun dengan paket aktif.
const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const session = require('./helpers/session');

const PORT = 45890;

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

async function open(pathname, cookie) {
    const response = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
        redirect: 'manual',
        headers: cookie ? { cookie } : {}
    });
    return { status: response.status, body: response.status === 200 ? await response.text() : '' };
}

async function main() {
    console.log('Uji kartu game dan gerbang paket\n');
    await waitForServer();

    await test('dashboard memuat kartu Bubble berupa thumbnail dan tautan aplikasi', async () => {
        const result = await open('/dashboard.html');
        assert.strictEqual(result.status, 200);
        assert.ok(result.body.includes('id="games"'), 'blok game harus ada');
        assert.ok(result.body.includes('/games/bubble-256.png'), 'kartu memakai thumbnail');
        assert.ok(result.body.includes('/games/bubble-256.webp'), 'thumbnail webp disiapkan');
        assert.ok(result.body.includes("href: '/index.html'"), 'kartu menautkan aplikasi BULTOK');
        assert.ok(result.body.includes('data-locked'), 'kartu punya penanda terkunci');
    });

    await test('thumbnail tersedia sebagai berkas gambar', async () => {
        const png = await open('/games/bubble-256.png');
        assert.strictEqual(png.status, 200);
        const webp = await open('/games/bubble-256.webp');
        assert.strictEqual(webp.status, 200);
    });

    await test('aplikasi BULTOK memuat gerbang paket', async () => {
        const result = await open('/index.html');
        assert.strictEqual(result.status, 200);
        assert.ok(result.body.includes('BULTOK_GATE'), 'gerbang akses harus ada');
        assert.ok(result.body.includes('SUBSCRIPTION_REQUIRED'), 'gerbang menangani paket tidak aktif');
    });

    const tanpaPaket = await session.login(PORT, privateKey, {
        id: 'google-game-tanpa-paket',
        email: 'game.tanpapaket@gmail.com',
        name: 'Tanpa Paket'
    });

    await test('akun tanpa paket menerima status tidak aktif dari server', async () => {
        const me = await session.api(PORT, '/auth/me', { cookie: tanpaPaket.cookie });
        assert.strictEqual(me.status, 200);
        assert.strictEqual(me.body.subscription.active, false, 'gerbang harus menutup akses');
    });

    const pembeli = await session.login(PORT, privateKey, {
        id: 'google-game-pembeli',
        email: 'game.pembeli@gmail.com',
        name: 'Pembeli Game'
    });
    const admin = await session.login(PORT, privateKey, session.ADMIN);

    await test('setelah paket dikonfirmasi admin akses terbuka', async () => {
        const purchase = await session.api(PORT, '/transactions', {
            cookie: pembeli.cookie,
            body: { packageId: 'PKG-P7' }
        });
        assert.strictEqual(purchase.status, 201);
        const confirm = await session.api(PORT, `/admin/transactions/${purchase.body.transaction.id}/confirm`, {
            cookie: admin.cookie,
            body: {}
        });
        assert.strictEqual(confirm.status, 200);
        assert.strictEqual(confirm.body.subscription.state, 'AKTIF');

        const me = await session.api(PORT, '/auth/me', { cookie: pembeli.cookie });
        assert.strictEqual(me.body.subscription.active, true, 'gerbang harus terbuka');
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    process.exit(failed ? 1 : 0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
