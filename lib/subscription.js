const db = require('./db');
const config = require('./config');

const PENDING_STATUSES = ['MENUNGGU_PEMBAYARAN', 'PEMBAYARAN_TERDETEKSI', 'MENUNGGU_KONFIRMASI'];
const DEFAULT_PAYMENT_WINDOW_MS = Math.max(1, Number(config.PAYMENT_WINDOW_MINUTES) || 15) * 60 * 1000;

const STATES = {
    ACTIVE: 'AKTIF',
    NONE: 'BELUM_BERLANGGANAN',
    EXPIRED: 'KEDALUWARSA',
    PENDING: 'MENUNGGU_KONFIRMASI',
    REJECTED: 'DITOLAK',
    CANCELLED: 'TRANSAKSI_KEDALUWARSA'
};

function summary(transaction) {
    if (!transaction) {
        return null;
    }
    return {
        id: transaction.id,
        status: transaction.status,
        packageName: transaction.packageName,
        packageDays: transaction.packageDays,
        amount: transaction.packagePrice,
        createdAt: transaction.createdAt,
        paymentExpiresAt: transaction.payment ? transaction.payment.expiresAt : null,
        rejectionReason: transaction.verification ? transaction.verification.note : '',
        subscription: transaction.subscription || null
    };
}

function confirmedWindows(userId) {
    return db.listTransactions({ uid: userId })
        .filter((item) => item.status === 'BERHASIL' && item.subscription && item.subscription.endsAt)
        .map((item) => ({
            transaction: item,
            startedAt: Date.parse(item.subscription.startedAt),
            endsAt: Date.parse(item.subscription.endsAt)
        }))
        .sort((a, b) => a.startedAt - b.startedAt);
}

// Transaksi yang sudah lewat batas bayar tidak boleh dianggap menunggu selamanya.
function sweepExpired(userId) {
    const now = Date.now();
    const stale = db.listTransactions({ uid: userId }).filter((item) => (
        item.status === 'MENUNGGU_PEMBAYARAN'
        && item.payment
        && item.payment.expiresAt
        && Date.parse(item.payment.expiresAt) <= now
    ));
    for (const item of stale) {
        item.status = 'KEDALUWARSA';
        item.history = [...(item.history || []), {
            at: new Date(now).toISOString(),
            status: 'KEDALUWARSA',
            by: 'system',
            note: 'Batas waktu pembayaran lewat'
        }];
        db.saveTransaction(item);
    }
    return stale.length;
}

// Status langganan dihitung dari transaksi yang sudah dikonfirmasi admin.
// Tidak ada kolom "aktif" yang bisa diubah dari sisi klien.
function statusFor(userId, now = Date.now()) {
    sweepExpired(userId);
    const all = db.listTransactions({ uid: userId });
    const windows = confirmedWindows(userId);

    const current = windows.filter((win) => win.startedAt <= now && win.endsAt > now)
        .sort((a, b) => b.endsAt - a.endsAt)[0] || null;
    const queued = windows.filter((win) => win.startedAt > now).sort((a, b) => a.startedAt - b.startedAt)[0] || null;
    const lastEnd = windows.reduce((max, win) => Math.max(max, win.endsAt), 0);

    const lastTransaction = all[0] || null;
    const pending = all.find((item) => PENDING_STATUSES.includes(item.status)) || null;
    const rejected = all.find((item) => item.status === 'DITOLAK') || null;
    const expired = all.find((item) => item.status === 'KEDALUWARSA') || null;

    let state = STATES.NONE;
    if (current) {
        state = STATES.ACTIVE;
    } else if (pending) {
        state = STATES.PENDING;
    } else if (lastEnd && lastEnd <= now) {
        state = STATES.EXPIRED;
    } else if (rejected) {
        state = STATES.REJECTED;
    } else if (expired) {
        state = STATES.CANCELLED;
    } else if (lastTransaction && lastTransaction.status === 'DIBATALKAN') {
        state = STATES.CANCELLED;
    }

    return {
        state,
        active: state === STATES.ACTIVE,
        package: current ? {
            name: current.transaction.packageName,
            days: current.transaction.packageDays,
            price: current.transaction.packagePrice
        } : null,
        startedAt: current ? current.transaction.subscription.startedAt : null,
        endsAt: current ? current.transaction.subscription.endsAt : null,
        remainingMs: current ? Math.max(0, current.endsAt - now) : 0,
        remainingDays: current ? Math.max(0, Math.ceil((current.endsAt - now) / (24 * 60 * 60 * 1000))) : 0,
        queued: queued ? summary(queued.transaction) : null,
        pending: pending ? summary(pending) : null,
        lastTransaction: summary(lastTransaction)
    };
}

function isActive(userId, now = Date.now()) {
    return statusFor(userId, now).active;
}

// Aturan aktivasi (bagian 13 spesifikasi):
// - belum punya paket aktif -> mulai saat konfirmasi admin
// - masih aktif / masih ada sisa antrean -> mulai setelah masa aktif terakhir berakhir
function activationWindow(userId, days, now = Date.now()) {
    const windows = confirmedWindows(userId);
    const lastEnd = windows.reduce((max, win) => Math.max(max, win.endsAt), 0);
    const start = lastEnd > now ? lastEnd : now;
    return {
        startedAt: new Date(start).toISOString(),
        endsAt: new Date(start + Number(days) * 24 * 60 * 60 * 1000).toISOString()
    };
}

function paymentWindow(now = Date.now()) {
    return new Date(now + DEFAULT_PAYMENT_WINDOW_MS).toISOString();
}

module.exports = {
    STATES,
    PENDING_STATUSES,
    statusFor,
    isActive,
    activationWindow,
    paymentWindow,
    sweepExpired
};
