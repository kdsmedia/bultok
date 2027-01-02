const express = require('express');
const QRCode = require('qrcode');
const db = require('./db');
const config = require('./config');
const auth = require('./auth');
const subscription = require('./subscription');
const qris = require('./payments/qris');

const router = express.Router();

// Identitas dipasang sekali untuk semua rute: sesi Google (cookie/Bearer) atau
// kunci koneksi. Rute yang butuh login/admin memakai middleware di bawah.
router.use(auth.attachAuth);

const FIREBASE_WEB_CONFIG = {
    apiKey: process.env.FIREBASE_API_KEY || 'AIzaSyBH2YHMFD6zudCgBs3GFd90S5sNPyJBwco',
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${config.FIREBASE_PROJECT_ID}.firebaseapp.com`,
    projectId: config.FIREBASE_PROJECT_ID,
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '861040184878',
    appId: process.env.FIREBASE_APP_ID || '1:861040184878:web:17fe0028fa1060b04459bf'
};

// Konfirmasi ganda dijaga di dalam proses: satu transaksi hanya boleh diproses
// satu kali, sekalipun dua klik datang bersamaan.
const transactionLocks = new Set();

function locked(id, task) {
    if (transactionLocks.has(id)) {
        return false;
    }
    transactionLocks.add(id);
    try {
        task();
        return true;
    } finally {
        transactionLocks.delete(id);
    }
}

function publicUser(user) {
    return {
        id: user.id,
        name: db.displayName(user),
        email: user.email,
        photo: user.photo,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt,
        active: user.active !== false,
        admin: config.isAdminEmail(user.email)
    };
}

function publicPackage(item) {
    return {
        id: item.id,
        name: item.name,
        days: item.days,
        price: item.price,
        active: item.active,
        sort: item.sort
    };
}

function publicTransaction(record, options = {}) {
    if (!record) {
        return null;
    }
    const base = {
        id: record.id,
        status: record.status,
        packageId: record.packageId,
        packageName: record.packageName,
        packageDays: record.packageDays,
        amount: record.packagePrice,
        createdAt: record.createdAt,
        method: record.payment ? record.payment.method : 'QRIS',
        payment: record.payment ? {
            provider: record.payment.provider,
            referenceId: record.payment.referenceId,
            amount: record.payment.amount,
            qrString: record.payment.qrString,
            qrImageUrl: record.payment.qrImageUrl,
            expiresAt: record.payment.expiresAt,
            paidAt: record.payment.paidAt,
            providerStatus: record.payment.providerStatus,
            note: record.payment.note || null
        } : null,
        subscription: record.subscription || null,
        verification: {
            state: record.verification ? record.verification.state : 'MENUNGGU',
            checkedAt: record.verification ? record.verification.checkedAt : null,
            note: record.verification ? record.verification.note : ''
        },
        history: record.history || []
    };
    if (options.admin) {
        base.buyer = {
            id: record.userId,
            name: record.userName,
            email: record.userEmail,
            photo: record.userPhoto
        };
        base.verification.adminEmail = record.verification ? record.verification.adminEmail : '';
        base.verification.adminId = record.verification ? record.verification.adminId : '';
        base.paymentRaw = record.payment ? record.payment.raw || null : null;
    }
    return base;
}

function pushHistory(record, status, by, note) {
    record.history = [...(record.history || []), {
        at: new Date().toISOString(),
        status,
        by,
        note: note || ''
    }];
}

function asyncRoute(handler) {
    return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

// ---------- Konfigurasi publik & autentikasi ----------

router.get('/public-config', (req, res) => {
    res.json({
        firebase: FIREBASE_WEB_CONFIG,
        timezone: config.TIMEZONE,
        currency: config.CURRENCY,
        payments: qris.describe()
    });
});

router.post('/auth/google', asyncRoute(async (req, res) => {
    const idToken = req.body && req.body.idToken;
    if (!idToken) {
        res.status(400).json({ error: 'Token Google wajib dikirim.', code: 'TOKEN_REQUIRED' });
        return;
    }

    let profile;
    try {
        profile = await auth.verifyIdToken(idToken);
    } catch (err) {
        res.status(err.status || 401).json({ error: err.message, code: err.code || 'INVALID_TOKEN' });
        return;
    }

    const user = db.upsertUser(profile);
    if (db.isUserDeleted(user)) {
        res.status(403).json({
            error: 'Akun ini sudah dihapus administrator. Hubungi administrator BULTOK.',
            code: 'ACCOUNT_DELETED'
        });
        return;
    }
    if (!db.isUserActive(user)) {
        res.status(403).json({
            error: 'Akun ini dinonaktifkan administrator. Hubungi administrator BULTOK.',
            code: 'ACCOUNT_DISABLED'
        });
        return;
    }
    const session = db.createSession(user.id, { userAgent: req.headers['user-agent'] });
    auth.setSessionCookie(res, session.token, session.expiresAt);

    if (config.isAdminEmail(user.email)) {
        db.logAdmin({
            adminId: user.id,
            adminEmail: user.email,
            action: 'LOGIN_ADMIN',
            targetType: 'session',
            targetId: user.id,
            result: 'OK'
        });
    }

    res.json({
        user: publicUser(user),
        subscription: subscription.statusFor(user.id),
        session: { token: session.token, expiresAt: session.expiresAt }
    });
}));

router.get('/auth/me', (req, res) => {
    if (req.authDisabled) {
        res.status(403).json(req.authDeleted
            ? { error: 'Akun ini sudah dihapus administrator.', code: 'ACCOUNT_DELETED' }
            : { error: 'Akun ini dinonaktifkan administrator.', code: 'ACCOUNT_DISABLED' });
        return;
    }
    if (!req.auth) {
        res.status(401).json({ error: 'Belum login.', code: 'AUTH_REQUIRED' });
        return;
    }
    res.json({
        user: publicUser(req.auth.user),
        subscription: subscription.statusFor(req.auth.user.id),
        via: req.auth.via
    });
});

router.post('/auth/logout', (req, res) => {
    if (req.auth && req.auth.via === 'session') {
        db.destroySession(req.auth.token);
    }
    auth.clearSessionCookie(res);
    res.json({ ok: true });
});

// ---------- Paket & langganan ----------

router.get('/packages', (req, res) => {
    res.json({
        packages: db.listPackages().filter((item) => item.active).map(publicPackage)
    });
});

router.get('/subscription', auth.requireAuth, (req, res) => {
    res.json({ subscription: subscription.statusFor(req.auth.user.id) });
});

// ---------- Pembelian ----------

router.post('/transactions', auth.requireAuth, asyncRoute(async (req, res) => {
    const packageId = String((req.body && req.body.packageId) || '').trim();
    const pkg = db.getPackage(packageId);
    if (!pkg) {
        res.status(404).json({ error: 'Paket tidak ditemukan.', code: 'PACKAGE_NOT_FOUND' });
        return;
    }
    if (!pkg.active) {
        res.status(409).json({ error: 'Paket sedang tidak dijual.', code: 'PACKAGE_INACTIVE' });
        return;
    }

    const user = req.auth.user;
    const trxId = db.nextTransactionId();
    const now = new Date().toISOString();

    // Harga, durasi, dan nama paket disalin dari database saat transaksi dibuat.
    const record = {
        id: trxId,
        userId: user.id,
        userName: user.name,
        userEmail: user.email,
        userPhoto: user.photo,
        packageId: pkg.id,
        packageName: pkg.name,
        packageDays: pkg.days,
        packagePrice: pkg.price,
        createdAt: now,
        status: 'MENUNGGU_PEMBAYARAN',
        payment: {
            provider: null,
            method: 'QRIS',
            referenceId: null,
            amount: pkg.price,
            qrString: null,
            qrImageUrl: null,
            expiresAt: subscription.paymentWindow(),
            paidAt: null,
            providerStatus: null,
            note: null,
            raw: null
        },
        verification: { state: 'MENUNGGU', adminId: '', adminEmail: '', checkedAt: null, note: '' },
        subscription: null,
        history: [{ at: now, status: 'MENUNGGU_PEMBAYARAN', by: 'user', note: 'Transaksi dibuat' }]
    };

    let charge;
    try {
        charge = await qris.createCharge({
            trxId,
            amount: pkg.price,
            packageName: pkg.name,
            customer: { name: user.name, email: user.email }
        });
    } catch (err) {
        charge = {
            configured: false,
            note: `Gagal meminta QRIS ke penyedia: ${err.message}. Transaksi tetap menunggu pemeriksaan admin.`
        };
    }

    record.payment.provider = charge.provider || null;
    record.payment.referenceId = charge.referenceId || null;
    record.payment.qrString = charge.qrString || null;
    record.payment.qrImageUrl = charge.qrImageUrl || null;
    record.payment.expiresAt = charge.expiresAt || record.payment.expiresAt;
    record.payment.note = charge.note || null;

    db.saveTransaction(record);
    res.status(201).json({ transaction: publicTransaction(record), payments: qris.describe() });
}));

router.get('/transactions', auth.requireAuth, (req, res) => {
    const list = db.listTransactions({ uid: req.auth.user.id }).map((item) => publicTransaction(item));
    res.json({ transactions: list });
});

router.get('/transactions/:id', auth.requireAuth, (req, res) => {
    const record = db.getTransaction(req.params.id);
    const isOwner = record && record.userId === req.auth.user.id;
    const isAdmin = config.isAdminEmail(req.auth.user.email);
    if (!record || (!isOwner && !isAdmin)) {
        res.status(404).json({ error: 'Transaksi tidak ditemukan.', code: 'TRANSACTION_NOT_FOUND' });
        return;
    }
    res.json({ transaction: publicTransaction(record, { admin: isAdmin }) });
});

router.post('/transactions/:id/cancel', auth.requireAuth, (req, res) => {
    const record = db.getTransaction(req.params.id);
    if (!record || record.userId !== req.auth.user.id) {
        res.status(404).json({ error: 'Transaksi tidak ditemukan.', code: 'TRANSACTION_NOT_FOUND' });
        return;
    }
    if (record.status !== 'MENUNGGU_PEMBAYARAN') {
        res.status(409).json({ error: 'Transaksi ini tidak bisa dibatalkan.', code: 'INVALID_STATUS' });
        return;
    }
    record.status = 'DIBATALKAN';
    pushHistory(record, 'DIBATALKAN', `user:${req.auth.user.email}`, 'Dibatalkan pembeli');
    db.saveTransaction(record);
    res.json({ transaction: publicTransaction(record) });
});

// Gambar QRIS untuk sebuah transaksi. Isinya berasal dari payload yang dibentuk
// server; pengguna hanya bisa meminta transaksinya sendiri.
router.get('/transactions/:id/qris.png', auth.requireAuth, asyncRoute(async (req, res) => {
    const record = db.getTransaction(req.params.id);
    const isOwner = record && record.userId === req.auth.user.id;
    const isAdmin = config.isAdminEmail(req.auth.user.email);
    if (!record || (!isOwner && !isAdmin) || !record.payment || !record.payment.qrString) {
        res.status(404).json({ error: 'QRIS untuk transaksi ini tidak tersedia.', code: 'QR_NOT_FOUND' });
        return;
    }
    const buffer = await QRCode.toBuffer(record.payment.qrString, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 520,
        color: { dark: '#0b1220', light: '#ffffff' }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.type('png').send(buffer);
}));

// ---------- Webhook penyedia QRIS ----------

router.post('/payments/webhook', express.raw({ type: '*/*', limit: '64kb' }), (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const check = qris.verifyWebhook(req.headers, rawBody);
    if (!check.ok) {
        res.status(401).json({ error: check.reason, code: 'WEBHOOK_REJECTED' });
        return;
    }

    let payload;
    try {
        payload = JSON.parse(rawBody || '{}');
    } catch (err) {
        res.status(400).json({ error: 'Body webhook bukan JSON.', code: 'INVALID_BODY' });
        return;
    }

    const trxId = payload.referenceId || payload.reference_id || payload.trxId;
    const record = trxId ? db.getTransaction(trxId) : null;
    if (!record) {
        res.status(404).json({ error: 'Transaksi tidak ditemukan.', code: 'TRANSACTION_NOT_FOUND' });
        return;
    }

    const providerStatus = String(payload.status || '').toLowerCase();
    const mapped = qris.STATUS_MAP[providerStatus] || 'MENUNGGU_PEMBAYARAN';
    const paidAmount = Number(payload.amount ?? payload.total ?? 0);
    if (Number(paidAmount) !== Number(record.packagePrice)) {
        record.payment.note = 'Nominal webhook tidak sama dengan tagihan';
        db.saveTransaction(record);
        res.status(409).json({ error: 'Nominal tidak sesuai.', code: 'AMOUNT_MISMATCH' });
        return;
    }

    // Pembayaran hanya "terdeteksi"; aktivasi tetap menunggu konfirmasi admin.
    if (record.status === 'MENUNGGU_PEMBAYARAN' || record.status === 'PEMBAYARAN_TERDETEKSI') {
        record.status = mapped === 'PEMBAYARAN_TERDETEKSI' ? 'MENUNGGU_KONFIRMASI' : mapped;
        record.payment.paidAt = payload.paidAt || payload.paid_at || new Date().toISOString();
        record.payment.providerStatus = providerStatus;
        record.payment.raw = payload;
        pushHistory(record, record.status, 'webhook', 'Callback penyedia QRIS');
        db.saveTransaction(record);
    }

    res.json({ ok: true, status: record.status });
});

// ---------- Kunci koneksi (untuk OBS / integrasi) ----------

router.get('/keys', auth.requireAuth, (req, res) => {
    res.json({
        keys: db.listApiKeys(req.auth.user.id).map((item) => ({
            id: item.id,
            name: item.name,
            prefix: item.prefix,
            createdAt: item.createdAt,
            lastUsedAt: item.lastUsedAt,
            revokedAt: item.revokedAt
        }))
    });
});

router.post('/keys', auth.requireAuth, (req, res) => {
    const name = String((req.body && req.body.name) || 'Kunci OBS').slice(0, 60);
    const created = db.createApiKey(req.auth.user.id, name);
    res.status(201).json({
        key: created.key,
        record: {
            id: created.record.id,
            name: created.record.name,
            prefix: created.record.prefix,
            createdAt: created.record.createdAt
        }
    });
});

router.delete('/keys/:id', auth.requireAuth, (req, res) => {
    const owned = db.listApiKeys(req.auth.user.id).some((item) => item.id === req.params.id);
    if (!owned) {
        res.status(404).json({ error: 'Kunci tidak ditemukan.', code: 'KEY_NOT_FOUND' });
        return;
    }
    db.revokeApiKey(req.params.id);
    res.json({ ok: true });
});

// ---------- Admin ----------

router.get('/admin/overview', auth.requireAdmin, (req, res) => {
    const allTransactions = db.listTransactions({});
    const users = db.listUsers();
    const counts = allTransactions.reduce((acc, item) => {
        acc[item.status] = (acc[item.status] || 0) + 1;
        return acc;
    }, {});
    res.json({
        users: users.length,
        packages: db.listPackages().length,
        transactions: allTransactions.length,
        pendingVerification: (counts.MENUNGGU_KONFIRMASI || 0) + (counts.MENUNGGU_PEMBAYARAN || 0),
        statusCounts: counts,
        revenue: allTransactions
            .filter((item) => item.status === 'BERHASIL')
            .reduce((sum, item) => sum + Number(item.packagePrice || 0), 0),
        payments: qris.describe()
    });
});

// ---------- Kunci API sistem ----------
// Nilai kunci tidak pernah dikirim balik ke klien maupun ditulis ke log;
// yang tampil hanya bentuk tersamarkan dan status hasil pemeriksaan nyata.
const SYSTEM_KEY_MIN = 16;
const SYSTEM_KEY_MAX = 200;

function systemKeyStatus(record) {
    if (!record) {
        return 'BELUM_ADA';
    }
    const value = String(record.value || '');
    if (value.length < SYSTEM_KEY_MIN || /\s/.test(value)) {
        return 'TIDAK_VALID';
    }
    return record.active === false ? 'TERSIMPAN' : 'AKTIF';
}

function systemKeyView(record) {
    if (!record) {
        return { status: 'BELUM_ADA', masked: null };
    }
    const hidden = '•'.repeat(Math.max(6, Math.min(16, Number(record.length || 0) - 8)));
    return {
        status: systemKeyStatus(record),
        masked: `${record.prefix}${hidden}${record.suffix}`,
        length: record.length,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        updatedBy: record.updatedBy
    };
}

function readSystemKeyView() {
    try {
        return systemKeyView(db.readSystemKey());
    } catch (err) {
        return { status: 'TERJADI_KESALAHAN', masked: null, error: err.message };
    }
}

function validatedSystemKey(body) {
    const value = String((body && body.value) || '').trim();
    if (!value) {
        return { error: 'API Key wajib diisi.' };
    }
    if (value.length < SYSTEM_KEY_MIN) {
        return { error: `API Key terlalu pendek, minimal ${SYSTEM_KEY_MIN} karakter.` };
    }
    if (value.length > SYSTEM_KEY_MAX) {
        return { error: `API Key terlalu panjang, maksimal ${SYSTEM_KEY_MAX} karakter.` };
    }
    if (/\s/.test(value)) {
        return { error: 'API Key tidak boleh mengandung spasi.' };
    }
    return { value };
}

router.get('/admin/system-key', auth.requireAdmin, (req, res) => {
    res.json({ key: readSystemKeyView() });
});

router.post('/admin/system-key', auth.requireAdmin, (req, res) => {
    if (db.readSystemKey()) {
        res.status(409).json({ error: 'API Key sudah tersimpan. Gunakan tombol ubah.', code: 'KEY_EXISTS' });
        return;
    }
    const checked = validatedSystemKey(req.body);
    if (checked.error) {
        res.status(400).json({ error: checked.error, code: 'INVALID_API_KEY' });
        return;
    }
    const record = db.saveSystemKey(checked.value, { email: req.auth.user.email });
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'TAMBAH_API_KEY_SISTEM',
        targetType: 'system-key',
        targetId: 'system',
        result: 'OK',
        note: `Kunci ${record.prefix}…${record.suffix} (${record.length} karakter)`
    });
    res.status(201).json({ key: systemKeyView(record) });
});

router.patch('/admin/system-key', auth.requireAdmin, (req, res) => {
    if (!db.readSystemKey()) {
        res.status(404).json({ error: 'Belum ada API Key tersimpan.', code: 'KEY_NOT_FOUND' });
        return;
    }
    const checked = validatedSystemKey(req.body);
    if (checked.error) {
        res.status(400).json({ error: checked.error, code: 'INVALID_API_KEY' });
        return;
    }
    const record = db.saveSystemKey(checked.value, { email: req.auth.user.email });
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'UBAH_API_KEY_SISTEM',
        targetType: 'system-key',
        targetId: 'system',
        result: 'OK',
        note: `Kunci diganti menjadi ${record.prefix}…${record.suffix}`
    });
    res.json({ key: systemKeyView(record) });
});

router.delete('/admin/system-key', auth.requireAdmin, (req, res) => {
    const existed = db.clearSystemKey();
    if (!existed) {
        res.status(404).json({ error: 'Belum ada API Key tersimpan.', code: 'KEY_NOT_FOUND' });
        return;
    }
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'HAPUS_API_KEY_SISTEM',
        targetType: 'system-key',
        targetId: 'system',
        result: 'OK',
        note: 'API Key dihapus administrator'
    });
    res.json({ ok: true, key: { status: 'BELUM_ADA', masked: null } });
});

router.post('/admin/system-key/verify', auth.requireAdmin, (req, res) => {
    const value = String((req.body && req.body.value) || '');
    if (!value) {
        res.status(400).json({ error: 'API Key yang diperiksa wajib diisi.', code: 'INVALID_API_KEY' });
        return;
    }
    res.json({ match: db.systemKeyMatches(value) });
});

// ---------- Pengelolaan pengguna ----------

router.get('/admin/users/:id', auth.requireAdmin, (req, res) => {
    const user = db.getUser(req.params.id);
    if (!user || db.isUserDeleted(user)) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.', code: 'USER_NOT_FOUND' });
        return;
    }
    const transactions = db.listTransactions({ uid: user.id }).slice(0, 10).map((item) => ({
        id: item.id,
        status: item.status,
        packageName: item.packageName,
        packageDays: item.packageDays,
        amount: item.packagePrice,
        createdAt: item.createdAt,
        subscription: item.subscription || null
    }));
    res.json({
        user: { ...publicUser(user), note: user.note || '' },
        subscription: subscription.statusFor(user.id),
        transactions
    });
});

// Satu rute untuk semua perubahan akun dari panel: status aktif, nama tampilan,
// dan catatan internal admin. Status hanya berubah kalau `active` dikirim.
router.patch('/admin/users/:id', auth.requireAdmin, (req, res) => {
    const user = db.getUser(req.params.id);
    if (!user || db.isUserDeleted(user)) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.', code: 'USER_NOT_FOUND' });
        return;
    }
    const body = req.body || {};
    const hasActive = body.active !== undefined;
    const hasName = body.nameOverride !== undefined;
    const hasNote = body.note !== undefined;
    if (!hasActive && !hasName && !hasNote) {
        res.status(400).json({ error: 'Tidak ada perubahan yang dikirim.', code: 'INVALID_STATUS' });
        return;
    }
    const active = hasActive ? Boolean(body.active) : user.active !== false;
    if (hasActive && !active && config.isAdminEmail(user.email)) {
        res.status(409).json({ error: 'Akun administrator tidak bisa dinonaktifkan.', code: 'ADMIN_PROTECTED' });
        return;
    }

    let updated = user;
    if (hasName || hasNote) {
        const patch = {};
        if (hasName) patch.nameOverride = String(body.nameOverride || '');
        if (hasNote) patch.note = String(body.note || '');
        updated = db.updateUserProfile(user.id, patch) || updated;
    }
    if (hasActive) {
        updated = db.setUserActive(user.id, active) || updated;
    }

    const detail = [
        hasActive ? `status -> ${active ? 'aktif' : 'nonaktif'}` : '',
        hasName ? `nama tampilan -> ${db.displayName(updated) || '(kosong)'}` : '',
        hasNote ? 'catatan admin diperbarui' : ''
    ].filter(Boolean).join(', ');
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: hasActive ? (active ? 'AKTIFKAN_PENGGUNA' : 'NONAKTIFKAN_PENGGUNA') : 'UBAH_PENGGUNA',
        targetType: 'user',
        targetId: user.id,
        result: 'OK',
        note: `${user.email}: ${detail}`
    });
    res.json({
        user: { ...publicUser(updated), note: updated.note || '' },
        subscription: subscription.statusFor(user.id)
    });
});

// Hapus akun bersifat lunak: akun tidak bisa login lagi dan sesi/kunci OBS-nya
// diputus, tetapi transaksi tetap tersimpan supaya pendapatan tidak hilang.
router.delete('/admin/users/:id', auth.requireAdmin, (req, res) => {
    const user = db.getUser(req.params.id);
    if (!user || db.isUserDeleted(user)) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.', code: 'USER_NOT_FOUND' });
        return;
    }
    if (config.isAdminEmail(user.email)) {
        res.status(409).json({ error: 'Akun administrator tidak bisa dihapus.', code: 'ADMIN_PROTECTED' });
        return;
    }

    const sessions = db.clearSessionsForUser(user.id);
    const revokedKeys = db.listApiKeys(user.id)
        .filter((item) => !item.revokedAt && db.revokeApiKey(item.id))
        .length;
    db.setUserDeleted(user.id);
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'HAPUS_PENGGUNA',
        targetType: 'user',
        targetId: user.id,
        result: 'OK',
        note: `${user.email} dihapus; ${sessions} sesi diputus, ${revokedKeys} kunci OBS dicabut, transaksi tetap disimpan`
    });
    res.json({ ok: true, sessions, revokedKeys });
});

// Penetapan paket oleh admin memakai jalur transaksi yang sama dengan pembelian,
// supaya masa aktif tetap dihitung mesin langganan yang sudah ada.
router.post('/admin/users/:id/package', auth.requireAdmin, (req, res) => {
    const user = db.getUser(req.params.id);
    if (!user) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.', code: 'USER_NOT_FOUND' });
        return;
    }
    const packageId = String((req.body && req.body.packageId) || '').trim();
    const pkg = db.getPackage(packageId);
    if (!pkg) {
        res.status(404).json({ error: 'Paket tidak ditemukan.', code: 'PACKAGE_NOT_FOUND' });
        return;
    }

    const now = new Date();
    const window = subscription.activationWindow(user.id, pkg.days, now.getTime());
    const record = {
        id: db.nextTransactionId(),
        userId: user.id,
        userName: user.name,
        userEmail: user.email,
        userPhoto: user.photo,
        packageId: pkg.id,
        packageName: pkg.name,
        packageDays: pkg.days,
        packagePrice: pkg.price,
        createdAt: now.toISOString(),
        status: 'BERHASIL',
        payment: {
            provider: null,
            method: 'ADMIN',
            referenceId: `ADMIN-${req.auth.user.id}`,
            amount: pkg.price,
            qrString: null,
            qrImageUrl: null,
            expiresAt: null,
            paidAt: now.toISOString(),
            providerStatus: 'DIBERIKAN_ADMIN',
            note: 'Paket diberikan administrator tanpa pembayaran',
            raw: null
        },
        verification: {
            state: 'DISETUJUI',
            adminId: req.auth.user.id,
            adminEmail: req.auth.user.email,
            checkedAt: now.toISOString(),
            note: 'Diberikan administrator'
        },
        subscription: window,
        history: [{ at: now.toISOString(), status: 'BERHASIL', by: `admin:${req.auth.user.email}`, note: 'Paket diberikan administrator' }]
    };
    db.saveTransaction(record);
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'UBAH_PAKET_PENGGUNA',
        targetType: 'user',
        targetId: user.id,
        result: 'OK',
        note: `${pkg.name} (${pkg.days} hari) untuk ${user.email}, transaksi ${record.id}`
    });
    res.status(201).json({
        transaction: publicTransaction(record, { admin: true }),
        subscription: subscription.statusFor(user.id)
    });
});

router.get('/admin/users', auth.requireAdmin, (req, res) => {
    const query = String(req.query.q || '').toLowerCase();
    const list = db.listUsers()
        .filter((user) => !db.isUserDeleted(user))
        .filter((user) => !query || [db.displayName(user), user.name, user.email, user.id]
            .some((value) => String(value || '').toLowerCase().includes(query)))
        .map((user) => ({
            ...publicUser(user),
            note: user.note || '',
            subscription: subscription.statusFor(user.id)
        }));
    res.json({ users: list });
});

router.get('/admin/packages', auth.requireAdmin, (req, res) => {
    res.json({ packages: db.listPackages() });
});

router.post('/admin/packages', auth.requireAdmin, (req, res) => {
    const body = req.body || {};
    const days = Number(body.days);
    const price = Number(body.price);
    if (!body.name || !Number.isFinite(days) || days <= 0 || !Number.isFinite(price) || price < 0) {
        res.status(400).json({ error: 'Nama, durasi, dan harga paket wajib diisi dengan benar.', code: 'INVALID_PACKAGE' });
        return;
    }
    const created = db.savePackage({
        name: String(body.name).slice(0, 60),
        days,
        price: Math.round(price),
        active: body.active !== false,
        sort: Number.isFinite(Number(body.sort)) ? Number(body.sort) : undefined
    });
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'TAMBAH_PAKET',
        targetType: 'package',
        targetId: created.id,
        note: `${created.name} ${created.days} hari Rp${created.price}`
    });
    res.status(201).json({ package: created });
});

router.patch('/admin/packages/:id', auth.requireAdmin, (req, res) => {
    const existing = db.getPackage(req.params.id);
    if (!existing) {
        res.status(404).json({ error: 'Paket tidak ditemukan.', code: 'PACKAGE_NOT_FOUND' });
        return;
    }
    const body = req.body || {};
    const patch = { id: existing.id };
    if (body.name !== undefined) patch.name = String(body.name).slice(0, 60);
    if (body.days !== undefined) patch.days = Number(body.days);
    if (body.price !== undefined) patch.price = Math.round(Number(body.price));
    if (body.active !== undefined) patch.active = Boolean(body.active);
    if (body.sort !== undefined) patch.sort = Number(body.sort);
    if (patch.days !== undefined && (!Number.isFinite(patch.days) || patch.days <= 0)) {
        res.status(400).json({ error: 'Durasi paket tidak valid.', code: 'INVALID_PACKAGE' });
        return;
    }
    if (patch.price !== undefined && (!Number.isFinite(patch.price) || patch.price < 0)) {
        res.status(400).json({ error: 'Harga paket tidak valid.', code: 'INVALID_PACKAGE' });
        return;
    }
    const updated = db.savePackage(patch);
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'UBAH_PAKET',
        targetType: 'package',
        targetId: updated.id,
        note: JSON.stringify({ name: updated.name, days: updated.days, price: updated.price, active: updated.active })
    });
    res.json({ package: updated });
});

router.get('/admin/api-keys', auth.requireAdmin, (req, res) => {
    res.json({
        keys: db.listApiKeys().map((item) => {
            const owner = db.getUser(item.uid);
            return {
                id: item.id,
                name: item.name,
                prefix: item.prefix,
                createdAt: item.createdAt,
                lastUsedAt: item.lastUsedAt,
                revokedAt: item.revokedAt,
                owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null
            };
        })
    });
});

router.post('/admin/api-keys', auth.requireAdmin, (req, res) => {
    const uid = String((req.body && req.body.uid) || '').trim();
    const owner = uid ? db.getUser(uid) : null;
    if (!owner) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.', code: 'USER_NOT_FOUND' });
        return;
    }
    const created = db.createApiKey(owner.id, (req.body && req.body.name) || 'Kunci OBS');
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'BUAT_API_KEY',
        targetType: 'user',
        targetId: owner.id,
        note: created.record.id
    });
    res.status(201).json({ key: created.key, record: created.record });
});

router.delete('/admin/api-keys/:id', auth.requireAdmin, (req, res) => {
    const done = db.revokeApiKey(req.params.id);
    if (!done) {
        res.status(404).json({ error: 'Kunci tidak ditemukan.', code: 'KEY_NOT_FOUND' });
        return;
    }
    db.logAdmin({
        adminId: req.auth.user.id,
        adminEmail: req.auth.user.email,
        action: 'CABUT_API_KEY',
        targetType: 'api-key',
        targetId: req.params.id
    });
    res.json({ ok: true });
});

router.get('/admin/transactions', auth.requireAdmin, (req, res) => {
    const list = db.listTransactions({ status: req.query.status, query: req.query.q })
        .map((item) => publicTransaction(item, { admin: true }));
    res.json({ transactions: list });
});

router.get('/admin/transactions/:id', auth.requireAdmin, (req, res) => {
    const record = db.getTransaction(req.params.id);
    if (!record) {
        res.status(404).json({ error: 'Transaksi tidak ditemukan.', code: 'TRANSACTION_NOT_FOUND' });
        return;
    }
    res.json({ transaction: publicTransaction(record, { admin: true }) });
});

router.get('/admin/logs', auth.requireAdmin, (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    res.json({ logs: db.listAdminLogs(limit) });
});

// Konfirmasi pembayaran: satu-satunya jalan mengaktifkan paket.
router.post('/admin/transactions/:id/confirm', auth.requireAdmin, (req, res) => {
    const record = db.getTransaction(req.params.id);
    if (!record) {
        res.status(404).json({ error: 'Transaksi tidak ditemukan.', code: 'TRANSACTION_NOT_FOUND' });
        return;
    }

    locked(record.id, () => {
        const fresh = db.getTransaction(record.id);
        if (fresh.status === 'BERHASIL') {
            res.status(409).json({ error: 'Transaksi ini sudah dikonfirmasi.', code: 'ALREADY_CONFIRMED' });
            return;
        }
        if (['DITOLAK', 'DIBATALKAN', 'KEDALUWARSA'].includes(fresh.status)) {
            res.status(409).json({ error: `Transaksi berstatus ${fresh.status} tidak bisa dikonfirmasi.`, code: 'INVALID_STATUS' });
            return;
        }
        if (Number(fresh.payment && fresh.payment.amount) !== Number(fresh.packagePrice)) {
            res.status(409).json({ error: 'Nominal transaksi tidak sesuai dengan harga paket.', code: 'AMOUNT_MISMATCH' });
            return;
        }
        const note = String((req.body && req.body.note) || '').slice(0, 300);
        const now = new Date();
        const window = subscription.activationWindow(fresh.userId, fresh.packageDays, now.getTime());

        fresh.status = 'BERHASIL';
        fresh.verification = {
            state: 'DISETUJUI',
            adminId: req.auth.user.id,
            adminEmail: req.auth.user.email,
            checkedAt: now.toISOString(),
            note
        };
        fresh.subscription = window;
        if (!fresh.payment.paidAt) {
            fresh.payment.paidAt = now.toISOString();
        }
        pushHistory(fresh, 'BERHASIL', `admin:${req.auth.user.email}`, note || 'Pembayaran dikonfirmasi admin');
        db.saveTransaction(fresh);

        db.logAdmin({
            adminId: req.auth.user.id,
            adminEmail: req.auth.user.email,
            action: 'KONFIRMASI_PEMBAYARAN',
            targetType: 'transaction',
            targetId: fresh.id,
            result: 'OK',
            note: `Paket aktif ${window.startedAt} s/d ${window.endsAt}`
        });

        res.json({
            transaction: publicTransaction(fresh, { admin: true }),
            subscription: subscription.statusFor(fresh.userId)
        });
    }) || res.status(409).json({ error: 'Transaksi sedang diproses.', code: 'LOCKED' });
});

// Penolakan pembayaran: transaksi tetap tersimpan sebagai riwayat.
router.post('/admin/transactions/:id/reject', auth.requireAdmin, (req, res) => {
    const record = db.getTransaction(req.params.id);
    if (!record) {
        res.status(404).json({ error: 'Transaksi tidak ditemukan.', code: 'TRANSACTION_NOT_FOUND' });
        return;
    }
    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 300);
    if (!reason) {
        res.status(400).json({ error: 'Alasan penolakan wajib diisi.', code: 'REASON_REQUIRED' });
        return;
    }

    locked(record.id, () => {
        const fresh = db.getTransaction(record.id);
        if (fresh.status === 'BERHASIL') {
            res.status(409).json({ error: 'Transaksi yang sudah berhasil tidak bisa ditolak.', code: 'ALREADY_CONFIRMED' });
            return;
        }
        if (fresh.status === 'DITOLAK') {
            res.status(409).json({ error: 'Transaksi ini sudah ditolak.', code: 'ALREADY_REJECTED' });
            return;
        }
        fresh.status = 'DITOLAK';
        fresh.verification = {
            state: 'DITOLAK',
            adminId: req.auth.user.id,
            adminEmail: req.auth.user.email,
            checkedAt: new Date().toISOString(),
            note: reason
        };
        pushHistory(fresh, 'DITOLAK', `admin:${req.auth.user.email}`, reason);
        db.saveTransaction(fresh);

        db.logAdmin({
            adminId: req.auth.user.id,
            adminEmail: req.auth.user.email,
            action: 'TOLAK_PEMBAYARAN',
            targetType: 'transaction',
            targetId: fresh.id,
            result: 'DITOLAK',
            note: reason
        });

        res.json({
            transaction: publicTransaction(fresh, { admin: true }),
            subscription: subscription.statusFor(fresh.userId)
        });
    }) || res.status(409).json({ error: 'Transaksi sedang diproses.', code: 'LOCKED' });
});

router.use((err, req, res, next) => {
    console.error('API error:', err && err.message);
    res.status(500).json({ error: 'Terjadi kesalahan pada server.', code: 'SERVER_ERROR' });
});

module.exports = { router, publicTransaction, publicUser, publicPackage, FIREBASE_WEB_CONFIG };
