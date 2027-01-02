// Uji kesinkronan panel admin dengan server: setiap rute /api/admin/* harus
// benar-benar dipakai panel (metode dan path cocok), dan panel harus membaca
// field yang dikirim server supaya tidak ada data yang tampil kosong.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const API = fs.readFileSync(path.join(ROOT, 'lib', 'api.js'), 'utf8');
const PANEL = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
const CLIENT = fs.readFileSync(path.join(ROOT, 'public', 'app', 'client.js'), 'utf8');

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

// Rute admin di server: metode, path, dan penjaga hak akses.
function adminRoutes() {
    const routes = [];
    const pattern = /router\.(get|post|patch|put|delete)\(\s*'([^']+)'([^)]*)/g;
    let match;
    while ((match = pattern.exec(API)) !== null) {
        const [, method, route, tail] = match;
        if (!route.startsWith('/admin/')) {
            continue;
        }
        routes.push({
            method: method.toUpperCase(),
            route,
            guarded: /requireAdmin/.test(tail)
        });
    }
    return routes;
}

// Panggilan SID.api di panel: baca argumen sampai tanda kurung seimbang,
// lalu ambil path dan metode yang dipakai.
function panelCalls() {
    const calls = [];
    let index = PANEL.indexOf('SID.api(');
    while (index !== -1) {
        let depth = 0;
        let quote = null;
        let end = index + 'SID.api('.length - 1;
        for (let i = index + 'SID.api'.length; i < PANEL.length; i += 1) {
            const char = PANEL[i];
            if (quote) {
                if (char === '\\') {
                    i += 1;
                } else if (char === quote) {
                    quote = null;
                }
                continue;
            }
            if (char === "'" || char === '"' || char === '`') {
                quote = char;
                continue;
            }
            if (char === '(') {
                depth += 1;
            } else if (char === ')') {
                depth -= 1;
                if (depth === 0) {
                    end = i;
                    break;
                }
            }
        }
        const args = PANEL.slice(index, end + 1);
        const pathMatch = args.match(/\(\s*[`'"]([^`'"]+)/);
        if (pathMatch) {
            const raw = pathMatch[1].split('?')[0];
            const methodMatch = args.match(/method:\s*'([A-Z]+)'/);
            // Metode tanpa penanda eksplisit bergantung pada client.js (body -> POST),
            // jadi perlakukan sebagai "metode apa pun" alih-alih menebak.
            calls.push({ method: methodMatch ? methodMatch[1] : null, raw });
        }
        index = PANEL.indexOf('SID.api(', end);
    }
    return calls;
}

const CALLS = panelCalls();

function callMatches(call, route) {
    const pattern = route
        .split('/')
        .map((segment) => (segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('/');
    return new RegExp(`^${pattern}$`).test(call.raw);
}

function hasCall(method, route) {
    return CALLS.some((call) => (call.method === null || call.method === method) && callMatches(call, route));
}

function expectText(fragment, label) {
    assert.ok(PANEL.includes(fragment), `panel belum memakai ${label} (${fragment})`);
}

console.log('Uji kesinkronan panel admin\n');

test('setiap rute admin di server dipakai panel dengan metode yang sama', () => {
    const routes = adminRoutes();
    assert.ok(routes.length >= 20, 'rute admin tidak terbaca dengan benar');
    for (const item of routes) {
        assert.ok(item.guarded, `${item.route} harus dijaga requireAdmin`);
        assert.ok(
            hasCall(item.method, item.route),
            `panel tidak memanggil ${item.method} ${item.route}`
        );
    }
});

test('setiap panggilan panel menuju rute admin yang benar-benar ada', () => {
    const routes = adminRoutes();
    for (const call of CALLS) {
        if (!call.raw.startsWith('/admin/')) {
            continue;
        }
        assert.ok(
            routes.some((item) => (call.method === null || item.method === call.method) && callMatches(call, item.route)),
            `panel memanggil ${call.method} ${call.raw} yang tidak ada di server`
        );
    }
});

test('panel memakai rincian ringkasan yang dikirim server', () => {
    expectText('statusCounts', 'rincian status transaksi');
    expectText('data.packages', 'jumlah paket');
    expectText('payments.provider', 'nama penyedia QRIS');
    expectText('missingFields', 'daftar kolom QRIS yang belum terisi');
});

test('daftar pengguna ringkas dan pengelolaan akun lengkap ada di panel', () => {
    expectText('usr-avatar', 'avatar inisial di baris pengguna');
    expectText('>KELOLA</button>', 'tombol kelola per baris');
    expectText("$('userDelete')", 'tombol hapus akun');
    expectText("$('userEditToggle')", 'tombol edit akun');
    expectText("$('userNameInput')", 'kolom nama tampilan');
    expectText("$('userNoteInput')", 'kolom catatan admin');
    assert.ok(hasCall('DELETE', '/admin/users/:id'), 'panel harus menghapus lewat DELETE /admin/users/:id');
    assert.ok(/body:\s*\{\s*nameOverride/.test(PANEL), 'edit akun harus mengirim nameOverride');
});

test('konfirmasi panel memakai dialog sendiri, bukan window.confirm', () => {
    assert.ok(!/window\.confirm\s*\(/.test(PANEL),
        'window.confirm bisa diblokir webview sehingga tombol hapus tampak mati');
    expectText('id="confirmModal"', 'dialog konfirmasi di dalam halaman');
    expectText('function askConfirm', 'pembantu konfirmasi');
    expectText("$('confirmYes')", 'tombol setuju konfirmasi');
    expectText("$('confirmNo')", 'tombol batal konfirmasi');
    const confirms = PANEL.match(/await askConfirm\(/g) || [];
    assert.ok(confirms.length >= 7, `semua aksi berisiko harus lewat askConfirm (ditemukan ${confirms.length})`);
});

test('tidak ada id ganda di panel admin', () => {
    const ids = [...PANEL.matchAll(/\sid="([^"]+)"/g)].map((item) => item[1]);
    const seen = new Set();
    const duplicates = new Set();
    for (const id of ids) {
        if (seen.has(id)) {
            duplicates.add(id);
        }
        seen.add(id);
    }
    assert.deepStrictEqual([...duplicates], [], `id ganda membuat $('id') menunjuk elemen salah: ${[...duplicates].join(', ')}`);
});

test('panel menampilkan seluruh keadaan langganan pengguna', () => {
    expectText('sub.state', 'status langganan');
    expectText('sub.queued', 'antrean paket');
    expectText('sub.pending', 'transaksi menunggu');
});

test('detail transaksi memakai batas bayar, periode langganan, dan riwayat status', () => {
    expectText('payment.expiresAt', 'batas pembayaran');
    expectText('subscription.startedAt', 'periode langganan');
    expectText('item.history', 'riwayat status');
});

test('konfirmasi pembayaran mengirim catatan admin dan penolakan mengirim alasan', () => {
    assert.match(PANEL, /confirm[^;]*body:\s*\{\s*note:/s, 'konfirmasi harus mengirim note');
    assert.match(PANEL, /reject[^;]*body:\s*\{\s*reason\s*\}/s, 'penolakan harus mengirim reason');
});

test('panel bisa mengatur urutan paket dan memeriksa kunci API sistem', () => {
    expectText("$('pkgSort')", 'kolom urutan paket baru');
    expectText("$('pkgEditSort')", 'kolom urutan paket saat edit');
    expectText('key.length', 'panjang kunci tersimpan');
});

test('filter status transaksi di panel mengikuti daftar status server', () => {
    const subscription = fs.readFileSync(path.join(ROOT, 'lib', 'subscription.js'), 'utf8');
    const pending = subscription.match(/PENDING_STATUSES\s*=\s*\[([^\]]+)\]/);
    assert.ok(pending, 'PENDING_STATUSES tidak ditemukan');
    const options = new Set([...PANEL.matchAll(/<option value="([A-Z_]+)">/g)].map((item) => item[1]));

    for (const status of [...pending[1].matchAll(/'([A-Z_]+)'/g)].map((item) => item[1])) {
        assert.ok(options.has(status), `filter panel tidak punya status menunggu ${status}`);
    }

    // Panel tidak boleh mengarang status yang tidak dikenal server.
    const lib = ['api.js', 'db.js', 'subscription.js']
        .map((file) => fs.readFileSync(path.join(ROOT, 'lib', file), 'utf8'))
        .join('\n');
    for (const status of options) {
        assert.ok(lib.includes(status), `panel memakai status ${status} yang tidak ada di server`);
    }
});

test('tombol konfirmasi/tolak aktif untuk status yang sama dengan aturan server', () => {
    const serverGuard = API.match(/\[([^\]]+)\]\.includes\(fresh\.status\)/);
    const panelGuard = PANEL.match(/canDecide = !\[([^\]]+)\]\.includes/);
    assert.ok(serverGuard, 'aturan status server untuk konfirmasi tidak ditemukan');
    assert.ok(panelGuard, 'panel tidak punya aturan canDecide');
    const server = [...serverGuard[1].matchAll(/'([A-Z_]+)'/g)].map((item) => item[1]);
    const panel = [...panelGuard[1].matchAll(/'([A-Z_]+)'/g)].map((item) => item[1]);
    for (const status of server) {
        assert.ok(panel.includes(status), `tombol panel masih aktif untuk status ${status}`);
    }
});

test('peringatan QRIS dirender ke wadah tetap, tidak menumpuk', () => {
    expectText("$('statAlert')", 'wadah peringatan QRIS');
    assert.ok(!/\$\('stats'\)\.after\(/.test(PANEL), 'peringatan masih ditambahkan berulang setelah kartu ringkasan');
});

test('sesi berakhir saat panel terbuka langsung mengalihkan ke halaman login', () => {
    assert.match(CLIENT, /status === 401[\s\S]{0,200}location\.replace\('\/login\.html'\)/,
        'client.js harus mengalihkan ke login saat 401');
    assert.match(CLIENT, /!path\.startsWith\('\/auth\/'\)/, 'pengalihan tidak boleh mengganggu pemeriksaan sesi');
});

console.log(`\n${passed} lulus, ${failed} gagal`);
if (failed > 0) {
    process.exit(1);
}
