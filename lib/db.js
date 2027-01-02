const crypto = require('crypto');
const { createStore } = require('./store');
const config = require('./config');

const store = createStore(config.DATA_DIR);

const users = () => store.collection('users', () => ({}));
const packages = () => store.collection('packages', () => []);
const transactions = () => store.collection('transactions', () => ({}));
const sessions = () => store.collection('sessions', () => ({}));
const apiKeys = () => store.collection('api-keys', () => ({}));
const adminLogs = () => store.collection('admin-logs', () => []);
const settings = () => store.collection('settings', () => ({}));
const counters = () => store.collection('counters', () => ({ transaction: 0 }));

function hashToken(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function packageIdFor(code) {
    return `PKG-${code}`;
}

// Paket awal hanya ditanam sekali; sesudah itu Admin Panel yang menjadi sumber data.
function seedPackages() {
    packages().write((list) => {
        if (list.length > 0) {
            return list;
        }
        const now = new Date().toISOString();
        config.PACKAGE_SEED.forEach((item) => {
            list.push({
                id: packageIdFor(item.code),
                code: item.code,
                name: item.name,
                days: item.days,
                price: item.price,
                active: item.active,
                sort: item.sort,
                createdAt: now,
                updatedAt: now
            });
        });
        return list;
    });
}

function listPackages() {
    return [...packages().read()].sort((a, b) => (a.sort - b.sort) || (a.price - b.price));
}

function getPackage(id) {
    return packages().read().find((item) => item.id === id) || null;
}

function savePackage(input) {
    const now = new Date().toISOString();
    return packages().write((list) => {
        const existing = input.id ? list.find((item) => item.id === input.id) : null;
        if (existing) {
            existing.name = input.name ?? existing.name;
            existing.days = input.days ?? existing.days;
            existing.price = input.price ?? existing.price;
            existing.active = input.active ?? existing.active;
            existing.sort = input.sort ?? existing.sort;
            existing.updatedAt = now;
            return { ...existing };
        }
        const created = {
            id: input.id || `PKG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
            code: input.code || (input.id || '').replace(/^PKG-/, '') || crypto.randomBytes(3).toString('hex').toUpperCase(),
            name: input.name,
            days: input.days,
            price: input.price,
            active: input.active !== false,
            sort: input.sort ?? list.length + 1,
            createdAt: now,
            updatedAt: now
        };
        list.push(created);
        return { ...created };
    });
}

// Satu identitas Google = satu akun. ID diambil dari klaim `sub`/uid token, bukan email.
function upsertUser(profile) {
    const now = new Date().toISOString();
    return users().write((map) => {
        const existing = map[profile.id];
        if (existing) {
            existing.name = profile.name || existing.name;
            existing.email = profile.email || existing.email;
            existing.photo = profile.photo || existing.photo;
            existing.lastLoginAt = now;
            return { ...existing };
        }
        const created = {
            id: profile.id,
            name: profile.name || '',
            email: profile.email || '',
            photo: profile.photo || '',
            provider: profile.provider || 'google',
            active: true,
            createdAt: now,
            lastLoginAt: now
        };
        map[profile.id] = created;
        return { ...created };
    });
}

function getUser(id) {
    return users().read()[id] || null;
}

function listUsers() {
    return Object.values(users().read()).sort((a, b) => String(b.lastLoginAt).localeCompare(String(a.lastLoginAt)));
}

// Akun lama belum punya kolom `active`; dianggap aktif selama tidak ditandai false.
function isUserActive(user) {
    return Boolean(user) && user.active !== false;
}

function setUserActive(id, active) {
    return users().write((map) => {
        const user = map[id];
        if (!user) {
            return null;
        }
        user.active = Boolean(active);
        user.updatedAt = new Date().toISOString();
        return { ...user };
    });
}

// Nama tampilan bisa ditimpa administrator tanpa hilang saat pengguna login lagi
// (login hanya memperbarui `name` dari profil Google).
function displayName(user) {
    if (!user) {
        return '';
    }
    return user.nameOverride || user.name || '';
}

function updateUserProfile(id, patch = {}) {
    return users().write((map) => {
        const user = map[id];
        if (!user) {
            return null;
        }
        if (patch.nameOverride !== undefined) {
            const value = String(patch.nameOverride || '').trim().slice(0, 60);
            user.nameOverride = value || null;
        }
        if (patch.note !== undefined) {
            user.note = String(patch.note || '').trim().slice(0, 300);
        }
        user.updatedAt = new Date().toISOString();
        return { ...user };
    });
}

// Akun dihapus secara lunak: riwayat transaksi tetap utuh untuk pembukuan,
// tetapi akun tidak bisa login, sesi lama diputus, dan kunci OBS dicabut.
function setUserDeleted(id) {
    return users().write((map) => {
        const user = map[id];
        if (!user) {
            return null;
        }
        const now = new Date().toISOString();
        user.deletedAt = now;
        user.active = false;
        user.updatedAt = now;
        return { ...user };
    });
}

function isUserDeleted(user) {
    return Boolean(user) && Boolean(user.deletedAt);
}

function clearSessionsForUser(uid) {
    return sessions().write((map) => {
        let removed = 0;
        for (const [key, session] of Object.entries(map)) {
            if (session.uid === uid) {
                delete map[key];
                removed += 1;
            }
        }
        return removed;
    });
}

// Kunci API sistem: nilainya hanya tersimpan di server dan tidak pernah dikirim
// balik ke klien, hanya bentuk tersamarkan dan statusnya.
function readSystemKey() {
    const record = settings().read().systemApiKey || null;
    return record ? { ...record } : null;
}

function saveSystemKey(value, meta = {}) {
    const now = new Date().toISOString();
    return settings().write((map) => {
        const previous = map.systemApiKey || null;
        map.systemApiKey = {
            value: String(value),
            prefix: String(value).slice(0, 4),
            suffix: String(value).slice(-4),
            length: String(value).length,
            active: true,
            createdAt: previous ? previous.createdAt : now,
            updatedAt: now,
            updatedBy: meta.email || ''
        };
        return { ...map.systemApiKey };
    });
}

function clearSystemKey() {
    return settings().write((map) => {
        const existed = Boolean(map.systemApiKey);
        delete map.systemApiKey;
        return existed;
    });
}

function systemKeyMatches(value) {
    const record = readSystemKey();
    return Boolean(record && record.value === String(value));
}

function createSession(uid, meta = {}) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const expiresAt = new Date(now + config.SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    sessions().write((map) => {
        // bersihkan sesi kedaluwarsa supaya berkas tidak membengkak
        for (const [key, session] of Object.entries(map)) {
            if (Date.parse(session.expiresAt) <= now) {
                delete map[key];
            }
        }
        map[hashToken(token)] = {
            uid,
            createdAt: new Date(now).toISOString(),
            expiresAt,
            lastSeenAt: new Date(now).toISOString(),
            userAgent: String(meta.userAgent || '').slice(0, 200)
        };
        return map;
    });
    return { token, expiresAt };
}

function readSession(token) {
    if (!token) {
        return null;
    }
    const key = hashToken(token);
    const session = sessions().read()[key];
    if (!session) {
        return null;
    }
    if (Date.parse(session.expiresAt) <= Date.now()) {
        destroySession(token);
        return null;
    }
    const user = getUser(session.uid);
    if (!user) {
        destroySession(token);
        return null;
    }
    return { session, user };
}

function destroySession(token) {
    if (!token) {
        return false;
    }
    const key = hashToken(token);
    return sessions().write((map) => {
        const existed = Boolean(map[key]);
        delete map[key];
        return existed;
    });
}

function createApiKey(uid, name) {
    const raw = `blt_${crypto.randomBytes(24).toString('hex')}`;
    const now = new Date().toISOString();
    const record = apiKeys().write((map) => {
        const id = `KEY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        map[id] = {
            id,
            uid,
            name: String(name || 'Kunci OBS'),
            prefix: raw.slice(0, 12),
            hash: hashToken(raw),
            createdAt: now,
            lastUsedAt: null,
            revokedAt: null
        };
        return { ...map[id] };
    });
    return { key: raw, record };
}

function findApiKey(raw) {
    if (!raw) {
        return null;
    }
    const hash = hashToken(raw);
    const map = apiKeys().read();
    const found = Object.values(map).find((item) => item.hash === hash && !item.revokedAt);
    if (!found) {
        return null;
    }
    const user = getUser(found.uid);
    if (!user) {
        return null;
    }
    apiKeys().write((map2) => {
        if (map2[found.id]) {
            map2[found.id].lastUsedAt = new Date().toISOString();
        }
        return map2;
    });
    return { key: found, user };
}

function listApiKeys(uid) {
    return Object.values(apiKeys().read())
        .filter((item) => !uid || item.uid === uid)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function revokeApiKey(id) {
    return apiKeys().write((map) => {
        if (!map[id]) {
            return false;
        }
        map[id].revokedAt = new Date().toISOString();
        return true;
    });
}

// ID transaksi berurutan per tahun, dijaga penghitung yang ikut tersimpan,
// lalu dipastikan belum dipakai (tidak pernah menimpa transaksi lama).
function nextTransactionId() {
    const year = new Date().getFullYear();
    return transactions().write((map) => {
        let sequence = counters().write((state) => {
            state.transaction = Number(state.transaction || 0) + 1;
            return state.transaction;
        });
        let id = `BLT-TRX-${year}-${String(sequence).padStart(6, '0')}`;
        while (map[id]) {
            sequence = counters().write((state) => {
                state.transaction = Number(state.transaction || 0) + 1;
                return state.transaction;
            });
            id = `BLT-TRX-${year}-${String(sequence).padStart(6, '0')}`;
        }
        return id;
    });
}

function saveTransaction(record) {
    return transactions().write((map) => {
        map[record.id] = record;
        return { ...record };
    });
}

function getTransaction(id) {
    const record = transactions().read()[id];
    return record ? { ...record } : null;
}

function listTransactions(filter = {}) {
    let list = Object.values(transactions().read());
    if (filter.uid) {
        list = list.filter((item) => item.userId === filter.uid);
    }
    if (filter.status && filter.status !== 'ALL') {
        list = list.filter((item) => item.status === filter.status);
    }
    if (filter.query) {
        const needle = String(filter.query).toLowerCase();
        list = list.filter((item) => [item.id, item.userName, item.userEmail]
            .some((value) => String(value || '').toLowerCase().includes(needle)));
    }
    return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function logAdmin(entry) {
    return adminLogs().write((list) => {
        const record = {
            id: `LOG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
            at: new Date().toISOString(),
            adminId: entry.adminId || '',
            adminEmail: entry.adminEmail || '',
            action: entry.action,
            targetType: entry.targetType || '',
            targetId: entry.targetId || '',
            result: entry.result || 'OK',
            note: entry.note || ''
        };
        list.push(record);
        // simpan riwayat secukupnya, jangan sampai berkas tumbuh tanpa batas
        while (list.length > 5000) {
            list.shift();
        }
        return record;
    });
}

function listAdminLogs(limit = 200) {
    return adminLogs().read().slice(-limit).reverse();
}

module.exports = {
    displayName,
    updateUserProfile,
    setUserDeleted,
    isUserDeleted,
    clearSessionsForUser,
    config,
    seedPackages,
    listPackages,
    getPackage,
    savePackage,
    upsertUser,
    getUser,
    listUsers,
    isUserActive,
    setUserActive,
    readSystemKey,
    saveSystemKey,
    clearSystemKey,
    systemKeyMatches,
    createSession,
    readSession,
    destroySession,
    createApiKey,
    findApiKey,
    listApiKeys,
    revokeApiKey,
    nextTransactionId,
    saveTransaction,
    getTransaction,
    listTransactions,
    logAdmin,
    listAdminLogs
};
