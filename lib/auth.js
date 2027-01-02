const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const subscription = require('./subscription');

class AuthError extends Error {
    constructor(message, code = 'UNAUTHORIZED') {
        super(message);
        this.code = code;
        this.status = 401;
    }
}

function base64UrlDecode(value) {
    return Buffer.from(String(value), 'base64url').toString('utf8');
}

let keyCache = { keys: null, fetchedAt: 0 };

async function fetchGoogleKeys() {
    const response = await fetch(config.FIREBASE_JWKS_URL, { headers: { accept: 'application/json' } });
    if (!response.ok) {
        throw new AuthError('Tidak dapat mengambil kunci publik Google', 'KEYS_UNAVAILABLE');
    }
    const body = await response.json();
    return Array.isArray(body.keys) ? body.keys : [];
}

// Sumber kunci bisa diganti saat pengujian; produksi selalu memakai JWKS Google.
let keySource = fetchGoogleKeys;

function setKeySource(source) {
    keySource = source || fetchGoogleKeys;
    keyCache = { keys: null, fetchedAt: 0 };
}

async function getKeys(kid) {
    const fresh = keyCache.keys && Date.now() - keyCache.fetchedAt < 60 * 60 * 1000;
    if (fresh && (!kid || keyCache.keys.some((key) => key.kid === kid))) {
        return keyCache.keys;
    }
    const keys = await keySource();
    keyCache = { keys, fetchedAt: Date.now() };
    return keys;
}

// Verifikasi ID token Firebase di backend: tanda tangan RS256, issuer, audiens,
// masa berlaku, dan klaim subjek. Email dari klien tidak pernah dipercaya sendiri.
async function verifyIdToken(idToken) {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) {
        throw new AuthError('Token Google tidak valid', 'INVALID_TOKEN');
    }
    const [encodedHeader, encodedPayload, encodedSignature] = parts;

    let header;
    let payload;
    try {
        header = JSON.parse(base64UrlDecode(encodedHeader));
        payload = JSON.parse(base64UrlDecode(encodedPayload));
    } catch (err) {
        throw new AuthError('Token Google tidak dapat dibaca', 'INVALID_TOKEN');
    }

    if (header.alg !== 'RS256') {
        throw new AuthError('Algoritma token tidak didukung', 'INVALID_TOKEN');
    }

    const keys = await getKeys(header.kid);
    const jwk = keys.find((key) => key.kid === header.kid) || (keys.length === 1 ? keys[0] : null);
    if (!jwk) {
        throw new AuthError('Kunci publik token tidak ditemukan', 'INVALID_TOKEN');
    }

    let verified = false;
    try {
        const publicKey = crypto.createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: 'jwk' });
        verified = crypto.createVerify('RSA-SHA256')
            .update(`${encodedHeader}.${encodedPayload}`)
            .verify(publicKey, Buffer.from(encodedSignature, 'base64url'));
    } catch (err) {
        verified = false;
    }
    if (!verified) {
        throw new AuthError('Tanda tangan token tidak sah', 'INVALID_TOKEN');
    }

    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= now) {
        throw new AuthError('Token Google sudah kedaluwarsa', 'TOKEN_EXPIRED');
    }
    if (payload.iat && payload.iat > now + 120) {
        throw new AuthError('Waktu token tidak masuk akal', 'INVALID_TOKEN');
    }
    if (payload.aud !== config.FIREBASE_PROJECT_ID) {
        throw new AuthError('Token bukan milik aplikasi ini', 'INVALID_TOKEN');
    }
    if (payload.iss !== `https://securetoken.google.com/${config.FIREBASE_PROJECT_ID}`) {
        throw new AuthError('Penerbit token tidak dikenal', 'INVALID_TOKEN');
    }

    const uid = payload.user_id || payload.sub;
    if (!uid || (payload.sub && payload.user_id && payload.sub !== payload.user_id)) {
        throw new AuthError('Identitas pengguna tidak valid', 'INVALID_TOKEN');
    }

    return {
        id: String(uid),
        name: String(payload.name || '').slice(0, 120),
        email: String(payload.email || '').toLowerCase().slice(0, 200),
        photo: String(payload.picture || '').slice(0, 500),
        emailVerified: payload.email_verified !== false,
        provider: 'google'
    };
}

function parseCookies(header) {
    const result = {};
    String(header || '').split(';').forEach((chunk) => {
        const index = chunk.indexOf('=');
        if (index > 0) {
            const name = chunk.slice(0, index).trim();
            const value = chunk.slice(index + 1).trim();
            if (name) {
                result[name] = decodeURIComponent(value);
            }
        }
    });
    return result;
}

function credentialFrom(req) {
    const cookies = parseCookies(req.headers && req.headers.cookie);
    if (cookies[config.SESSION_COOKIE]) {
        return { type: 'session', value: cookies[config.SESSION_COOKIE] };
    }
    const header = req.headers && (req.headers.authorization || '');
    if (/^Bearer\s+/i.test(header)) {
        const value = header.replace(/^Bearer\s+/i, '').trim();
        return { type: value.startsWith('blt_') && value.length > 40 ? 'apiKey' : 'session', value };
    }
    if (req.headers && req.headers['x-api-key']) {
        return { type: 'apiKey', value: String(req.headers['x-api-key']) };
    }
    if (req.query && typeof req.query.key === 'string' && req.query.key) {
        return { type: req.query.key.startsWith('blt_') && req.query.key.length > 40 ? 'apiKey' : 'session', value: req.query.key };
    }
    return null;
}

function resolveCredential(req) {
    const credential = credentialFrom(req);
    if (!credential) {
        return null;
    }
    if (credential.type === 'apiKey') {
        const found = db.findApiKey(credential.value);
        return found ? { user: found.user, via: 'apiKey', keyId: found.key.id } : null;
    }
    const session = db.readSession(credential.value);
    return session ? { user: session.user, via: 'session', token: credential.value } : null;
}

// Pasang identitas (kalau ada) tanpa menolak permintaan. Akun yang dinonaktifkan
// administrator tidak dianggap punya identitas sah.
function attachAuth(req, res, next) {
    req.auth = resolveCredential(req);
    if (req.auth && !db.isUserActive(req.auth.user)) {
        req.authDeleted = db.isUserDeleted(req.auth.user);
        req.auth = null;
        req.authDisabled = true;
    }
    next();
}

function disabledResponse(req, res) {
    if (req.authDeleted) {
        res.status(403).json({ error: 'Akun ini sudah dihapus administrator.', code: 'ACCOUNT_DELETED' });
        return true;
    }
    res.status(403).json({ error: 'Akun ini dinonaktifkan administrator.', code: 'ACCOUNT_DISABLED' });
    return true;
}

function requireAuth(req, res, next) {
    if (req.authDisabled) {
        disabledResponse(req, res);
        return;
    }
    if (!req.auth) {
        res.status(401).json({ error: 'Silakan login dengan Google terlebih dahulu.', code: 'AUTH_REQUIRED' });
        return;
    }
    next();
}

function requireAdmin(req, res, next) {
    if (req.authDisabled) {
        disabledResponse(req, res);
        return;
    }
    if (!req.auth) {
        res.status(401).json({ error: 'Silakan login dengan Google terlebih dahulu.', code: 'AUTH_REQUIRED' });
        return;
    }
    if (!config.isAdminEmail(req.auth.user.email)) {
        db.logAdmin({
            adminId: req.auth.user.id,
            adminEmail: req.auth.user.email,
            action: 'AKSES_ADMIN_DITOLAK',
            targetType: 'admin-panel',
            result: 'DITOLAK',
            note: 'Email bukan administrator'
        });
        res.status(403).json({ error: 'Akun ini bukan administrator BULTOK.', code: 'ADMIN_ONLY' });
        return;
    }
    next();
}

// Fitur utama hanya untuk langganan yang aktif dan sudah dikonfirmasi admin.
function requireActiveSubscription(req, res, next) {
    if (!req.auth) {
        res.status(401).json({ error: 'Silakan login dengan Google terlebih dahulu.', code: 'AUTH_REQUIRED' });
        return;
    }
    const status = subscription.statusFor(req.auth.user.id);
    if (!status.active) {
        res.status(402).json({
            error: 'Paket langganan belum aktif.',
            code: 'SUBSCRIPTION_REQUIRED',
            subscription: status
        });
        return;
    }
    req.subscription = status;
    next();
}

function setSessionCookie(res, token, expiresAt) {
    const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
    res.setHeader('Set-Cookie', `${config.SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`);
}

function clearSessionCookie(res) {
    res.setHeader('Set-Cookie', `${config.SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

module.exports = {
    AuthError,
    verifyIdToken,
    setKeySource,
    parseCookies,
    resolveCredential,
    attachAuth,
    requireAuth,
    requireAdmin,
    requireActiveSubscription,
    setSessionCookie,
    clearSessionCookie
};
