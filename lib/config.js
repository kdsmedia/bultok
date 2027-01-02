const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

// ID token Firebase diterbitkan untuk project ini; audiens & issuer harus cocok.
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'bultok-dbec2';
// Kunci publik token Firebase (JWKS resmi Google, bukan kredensial rahasia).
const FIREBASE_JWKS_URL = process.env.FIREBASE_JWKS_URL
    || 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || 'appsidhanie@gmail.com')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);

const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const SESSION_COOKIE = 'bultok_session';

// Zona waktu tampilan (data tetap disimpan sebagai ISO/UTC).
const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Jakarta';
const CURRENCY = 'IDR';

// QRIS belum punya penyedia resmi: semua nilai diambil dari env/berkas konfigurasi,
// tidak ada endpoint atau kredensial yang dikarang di kode.
const PAYMENT_CONFIG_FILE = path.join(DATA_DIR, 'payment-config.json');

const PACKAGE_SEED = [
    { code: 'P7', name: 'PAKET 1 - 7 HARI', days: 7, price: 25000, active: true, sort: 1 },
    { code: 'P15', name: 'PAKET 2 - 15 HARI', days: 15, price: 6000, active: true, sort: 2 },
    { code: 'P30', name: 'PAKET 3 - 30 HARI', days: 30, price: 90000, active: true, sort: 3 }
];

function isAdminEmail(email) {
    return ADMIN_EMAILS.includes(String(email || '').trim().toLowerCase());
}

module.exports = {
    DATA_DIR,
    FIREBASE_PROJECT_ID,
    FIREBASE_JWKS_URL,
    ADMIN_EMAILS,
    SESSION_DAYS,
    SESSION_COOKIE,
    TIMEZONE,
    CURRENCY,
    PAYMENT_CONFIG_FILE,
    PACKAGE_SEED,
    isAdminEmail
};
