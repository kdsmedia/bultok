const assert = require('assert');
const { userInfo, profilePictureOf } = require('../lib/user-info');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed += 1;
        console.log(`  ok   ${name}`);
    } catch (err) {
        failed += 1;
        console.log(`  FAIL ${name}\n       ${err.message}`);
    }
}

console.log('Uji foto profil penonton\n');

test('payload v2: profilePictureMedium.url[]', () => {
    const user = {
        userId: '123',
        nickname: 'Budi Santoso',
        uniqueId: 'budi_123',
        profilePictureMedium: { url: ['https://cdn.tiktok.com/medium.jpg'] }
    };
    assert.strictEqual(profilePictureOf(user), 'https://cdn.tiktok.com/medium.jpg');
    assert.strictEqual(userInfo(user).displayName, 'Budi Santoso');
});

test('payload v1: profilePicture.urls[]', () => {
    const user = {
        uniqueId: 'siti',
        nickname: 'Siti',
        profilePicture: { urls: ['https://cdn.tiktok.com/siti.jpg'] }
    };
    assert.strictEqual(profilePictureOf(user), 'https://cdn.tiktok.com/siti.jpg');
});

test('payload v3: avatarMedium.urlList[]', () => {
    const user = { nickname: 'Rina', avatarMedium: { urlList: ['https://cdn.tiktok.com/rina.jpg'] } };
    assert.strictEqual(profilePictureOf(user), 'https://cdn.tiktok.com/rina.jpg');
});

test('foto berupa string langsung', () => {
    assert.strictEqual(profilePictureOf({ avatarThumb: 'https://cdn.tiktok.com/t.jpg' }), 'https://cdn.tiktok.com/t.jpg');
    assert.strictEqual(profilePictureOf({ profilePictureUrl: 'https://cdn.tiktok.com/p.jpg' }), 'https://cdn.tiktok.com/p.jpg');
});

test('foto http diubah ke https agar tidak diblokir browser', () => {
    assert.strictEqual(
        profilePictureOf({ profilePicture: { url: ['http://cdn.tiktok.com/a.jpg'] } }),
        'https://cdn.tiktok.com/a.jpg'
    );
});

test('daftar url kosong dilewati, memakai field berikutnya', () => {
    const user = {
        profilePictureLarge: { url: [] },
        profilePicture: { urls: ['https://cdn.tiktok.com/cadangan.jpg'] }
    };
    assert.strictEqual(profilePictureOf(user), 'https://cdn.tiktok.com/cadangan.jpg');
});

test('tanpa foto tetap aman (tidak error)', () => {
    assert.strictEqual(profilePictureOf({ nickname: 'Tanpa Foto' }), '');
    assert.strictEqual(profilePictureOf(null), '');
    assert.deepStrictEqual(userInfo(null), { uniqueId: 'unknown', displayName: '', profilePictureUrl: '' });
});

test('nama tampilan dipakai, username tetap tersimpan', () => {
    const info = userInfo({ userId: '9', uniqueId: 'handle_9', nickname: 'Nama Keren' });
    assert.strictEqual(info.displayName, 'Nama Keren');
    assert.strictEqual(info.uniqueId, 'handle_9');
});

console.log(`\n${passed} lulus, ${failed} gagal`);
if (failed > 0) {
    process.exitCode = 1;
}
