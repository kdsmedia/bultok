// Perkakas uji login BULTOK.
//
// Token Google dibuat dengan kunci RSA lokal dan kunci publiknya dipasang lewat
// setKeySource() (jalur yang sama dengan JWKS Google), jadi verifikasi tanda
// tangan, issuer, audiens, dan masa berlaku tetap diuji apa adanya.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'bultok-dbec2';

function useTempDataDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidhanie-test-'));
    process.env.DATA_DIR = dir;
    return dir;
}

function installTestKeys() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    jwk.kid = 'uji-1';
    jwk.alg = 'RS256';
    jwk.use = 'sig';
    const auth = require('../../lib/auth');
    auth.setKeySource(async () => [jwk]);
    return { privateKey, jwk };
}

function encode(value) {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function makeIdToken(privateKey, claims = {}) {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
        iss: `https://securetoken.google.com/${PROJECT_ID}`,
        aud: PROJECT_ID,
        iat: now,
        exp: now + 3600,
        email_verified: true,
        ...claims
    };
    if (!payload.sub && !payload.user_id) {
        payload.sub = 'uid-uji';
    }
    payload.sub = payload.sub || payload.user_id;
    payload.user_id = payload.user_id || payload.sub;

    const signingInput = `${encode({ alg: 'RS256', kid: 'uji-1', typ: 'JWT' })}.${encode(payload)}`;
    const signature = crypto.createSign('RSA-SHA256').update(signingInput).sign(privateKey).toString('base64url');
    return `${signingInput}.${signature}`;
}

async function api(port, pathname, options = {}) {
    const headers = {};
    if (options.cookie) {
        headers.cookie = options.cookie;
    }
    if (options.body !== undefined) {
        headers['content-type'] = 'application/json';
    }
    const response = await fetch(`http://127.0.0.1:${port}/api${pathname}`, {
        method: options.method || (options.body !== undefined ? 'POST' : 'GET'),
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    });
    let payload = null;
    try {
        payload = await response.json();
    } catch (err) {
        payload = null;
    }
    const setCookie = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    const sessionCookie = setCookie.map((item) => item.split(';')[0]).find((item) => item.startsWith('bultok_session='));
    return { status: response.status, body: payload, cookie: sessionCookie || null };
}

async function login(port, privateKey, profile) {
    const idToken = makeIdToken(privateKey, {
        sub: profile.id,
        user_id: profile.id,
        email: profile.email,
        name: profile.name,
        picture: profile.photo || ''
    });
    const result = await api(port, '/auth/google', { body: { idToken } });
    if (result.status !== 200) {
        throw new Error(`login ${profile.email} gagal: ${result.status} ${JSON.stringify(result.body)}`);
    }
    return { cookie: result.cookie, session: result.body, user: result.body.user };
}

const ADMIN = { id: 'uid-admin', email: 'appsidhanie@gmail.com', name: 'Admin BULTOK' };

// Alur lengkap seperti pengguna sungguhan: login Google -> beli paket ->
// admin konfirmasi -> kunci koneksi OBS diterbitkan.
async function activateSubscription(port, privateKey, profile, packageId = 'PKG-P7') {
    const user = await login(port, privateKey, profile);
    const purchase = await api(port, '/transactions', {
        cookie: user.cookie,
        body: { packageId }
    });
    if (purchase.status !== 201) {
        throw new Error(`pembelian gagal: ${purchase.status} ${JSON.stringify(purchase.body)}`);
    }
    const admin = await login(port, privateKey, ADMIN);
    const confirm = await api(port, `/admin/transactions/${purchase.body.transaction.id}/confirm`, {
        cookie: admin.cookie,
        body: {}
    });
    if (confirm.status !== 200) {
        throw new Error(`konfirmasi gagal: ${confirm.status} ${JSON.stringify(confirm.body)}`);
    }
    const key = await api(port, '/keys', { cookie: user.cookie, body: { name: 'Kunci uji' } });
    if (key.status !== 201) {
        throw new Error(`pembuatan kunci gagal: ${key.status} ${JSON.stringify(key.body)}`);
    }
    return {
        user: user.user,
        cookie: user.cookie,
        adminCookie: admin.cookie,
        transaction: confirm.body.transaction,
        key: key.body.key
    };
}

module.exports = {
    PROJECT_ID,
    ADMIN,
    useTempDataDir,
    installTestKeys,
    makeIdToken,
    api,
    login,
    activateSubscription
};
