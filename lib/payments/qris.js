const crypto = require('crypto');
const fs = require('fs');
const config = require('../config');
const qrisPayload = require('./qris-payload');

const STATUS_MAP = {
    pending: 'MENUNGGU_PEMBAYARAN',
    unpaid: 'MENUNGGU_PEMBAYARAN',
    paid: 'PEMBAYARAN_TERDETEKSI',
    success: 'PEMBAYARAN_TERDETEKSI',
    settled: 'PEMBAYARAN_TERDETEKSI',
    expired: 'KEDALUWARSA',
    failed: 'DIBATALKAN',
    cancelled: 'DIBATALKAN'
};

// Konfigurasi penyedia QRIS belum diberikan administrator. Semua nilai dibaca
// dari env atau data/payment-config.json; tidak ada endpoint/kredensial karangan
// di dalam kode. Selama kosong, transaksi tetap MENUNGGU_PEMBAYARAN dan admin
// memverifikasi manual.
const ENV_KEYS = {
    mode: 'QRIS_MODE',
    payload: 'QRIS_PAYLOAD',
    provider: 'QRIS_PROVIDER',
    merchantId: 'QRIS_MERCHANT_ID',
    apiKey: 'QRIS_API_KEY',
    createEndpoint: 'QRIS_CREATE_ENDPOINT',
    statusEndpoint: 'QRIS_STATUS_ENDPOINT',
    webhookSecret: 'QRIS_WEBHOOK_SECRET'
};

function readFileConfig() {
    try {
        return JSON.parse(fs.readFileSync(config.PAYMENT_CONFIG_FILE, 'utf8'));
    } catch (err) {
        return {};
    }
}

function loadConfig() {
    const file = readFileConfig();
    const merged = { ...file };
    for (const [field, envName] of Object.entries(ENV_KEYS)) {
        if (process.env[envName]) {
            merged[field] = process.env[envName];
        }
    }
    if (!merged.payload) {
        merged.payload = config.QRIS_PAYLOAD;
    }
    // Mode lokal = QRIS statis merchant dijadikan dinamis di server (tanpa API
    // penyedia). Mode http dipakai bila penyedia memberi endpoint resmi.
    if (!merged.mode) {
        merged.mode = merged.provider && merged.apiKey && merged.createEndpoint ? 'http' : 'local';
    }
    return merged;
}

function missingFields(cfg = loadConfig()) {
    if (cfg.mode === 'local') {
        const check = qrisPayload.verify(cfg.payload);
        return check.ok ? [] : ['payload'];
    }
    return ['provider', 'apiKey', 'createEndpoint'].filter((field) => !cfg[field]);
}

function isConfigured() {
    return missingFields().length === 0;
}

function describe() {
    const cfg = loadConfig();
    const check = cfg.mode === 'local' ? qrisPayload.verify(cfg.payload) : { ok: true };
    return {
        configured: isConfigured(),
        mode: cfg.mode,
        provider: cfg.provider || (cfg.mode === 'local' ? 'QRIS merchant (dinamis di server)' : null),
        merchant: cfg.mode === 'local' ? qrisPayload.merchant(cfg.payload) : null,
        merchantId: cfg.merchantId || null,
        hasWebhookSecret: Boolean(cfg.webhookSecret),
        missingFields: missingFields(cfg),
        note: isConfigured()
            ? null
            : (cfg.mode === 'local'
                ? `Payload QRIS merchant tidak sah: ${check.reason || 'payload kosong'}.`
                : 'Integrasi QRIS dinamis menunggu konfigurasi penyedia dari administrator (provider, kredensial, endpoint, dan webhook).')
    };
}

async function postJson(url, payload, headers = {}) {
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(payload)
    });
    const text = await response.text();
    let body = null;
    try {
        body = text ? JSON.parse(text) : null;
    } catch (err) {
        body = { raw: text };
    }
    if (!response.ok) {
        const error = new Error(`Penyedia QRIS menolak permintaan (${response.status})`);
        error.detail = body;
        throw error;
    }
    return body || {};
}

// Permintaan QRIS dinamis untuk satu transaksi. Nominal selalu dari database
// (bukan dari klien), dan setiap permintaan membawa ID transaksi sebagai acuan.
async function createCharge({ trxId, amount, packageName, customer }) {
    const cfg = loadConfig();

    // Mode lokal: nominal dari database disisipkan ke payload merchant dan CRC
    // dihitung ulang di server. Browser tidak pernah mengirim nominal.
    if (cfg.mode === 'local') {
        const check = qrisPayload.verify(cfg.payload);
        if (!check.ok) {
            return {
                configured: false,
                provider: null,
                referenceId: null,
                qrString: null,
                qrImageUrl: null,
                expiresAt: null,
                raw: null,
                note: `Payload QRIS merchant tidak sah: ${check.reason}. Transaksi menunggu pemeriksaan administrator.`
            };
        }
        const dynamic = qrisPayload.buildDynamic(cfg.payload, amount);
        const info = qrisPayload.merchant(cfg.payload);
        return {
            configured: true,
            provider: cfg.provider || 'QRIS merchant',
            referenceId: trxId,
            qrString: dynamic,
            qrImageUrl: null,
            expiresAt: null,
            raw: {
                mode: 'local',
                merchant: info.name,
                city: info.city,
                amount: Math.round(Number(amount)),
                payload: dynamic
            },
            note: null
        };
    }

    if (!isConfigured()) {
        return {
            configured: false,
            provider: cfg.provider || null,
            referenceId: null,
            qrString: null,
            qrImageUrl: null,
            expiresAt: null,
            raw: null,
            note: 'QRIS dinamis belum tersambung. Transaksi dicatat dan menunggu pemeriksaan administrator.'
        };
    }

    const body = await postJson(cfg.createEndpoint, {
        merchantId: cfg.merchantId || null,
        referenceId: trxId,
        amount,
        currency: config.CURRENCY,
        description: packageName,
        customer: customer ? { name: customer.name, email: customer.email } : null
    }, { Authorization: `Bearer ${cfg.apiKey}` });

    return {
        configured: true,
        provider: cfg.provider,
        referenceId: body.referenceId || body.reference_id || body.id || trxId,
        qrString: body.qrString || body.qr_string || body.qrContent || null,
        qrImageUrl: body.qrImageUrl || body.qr_url || null,
        expiresAt: body.expiresAt || body.expired_at || null,
        raw: body
    };
}

async function checkStatus(referenceId) {
    const cfg = loadConfig();
    if (!isConfigured() || !cfg.statusEndpoint || !referenceId) {
        return null;
    }
    const body = await postJson(cfg.statusEndpoint, { referenceId }, {
        Authorization: `Bearer ${cfg.apiKey}`
    });
    const providerStatus = String(body.status || '').toLowerCase();
    return {
        providerStatus,
        mappedStatus: STATUS_MAP[providerStatus] || 'MENUNGGU_PEMBAYARAN',
        amount: body.amount ?? body.total ?? null,
        paidAt: body.paidAt || body.paid_at || null,
        raw: body
    };
}

// Callback penyedia: tanda tangan HMAC-SHA256 atas body mentah wajib cocok.
// Tanpa rahasia webhook, callback apa pun ditolak (tidak ada jalur "percaya saja").
function verifyWebhook(headers, rawBody) {
    const cfg = loadConfig();
    if (!cfg.webhookSecret) {
        return { ok: false, reason: 'Rahasia webhook belum dikonfigurasi' };
    }
    const signature = headers['x-callback-signature'] || headers['x-signature'] || headers['x-qris-signature'];
    if (!signature) {
        return { ok: false, reason: 'Tanda tangan webhook tidak ada' };
    }
    const expected = crypto.createHmac('sha256', cfg.webhookSecret).update(rawBody || '').digest('hex');
    const provided = String(signature).replace(/^sha256=/, '').trim();
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, reason: 'Tanda tangan webhook tidak cocok' };
    }
    return { ok: true };
}

module.exports = {
    STATUS_MAP,
    loadConfig,
    describe,
    isConfigured,
    createCharge,
    checkStatus,
    verifyWebhook
};
