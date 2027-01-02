// Uji aturan Firebase: berkas harus ada, semuanya menolak akses klien, dan
// peta di firebase.json memang menunjuk ke berkas itu. Uji ini juga menjaga
// asumsi "klien tidak memakai database" tetap benar: begitu salah satu halaman
// memuat SDK Firestore/Realtime Database, aturan tolak-semua perlu ditinjau.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FIRESTORE = path.join(ROOT, 'firebase', 'firestore.rules');
const DATABASE = path.join(ROOT, 'firebase', 'database.rules.json');
const FIREBASE_JSON = path.join(ROOT, 'firebase.json');
const FIREBASERC = path.join(ROOT, '.firebaserc');
const CONFIG = path.join(ROOT, 'lib', 'config.js');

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

function read(file) {
    return fs.readFileSync(file, 'utf8');
}

function allowStatements(rules) {
    return rules
        .split('\n')
        .map((line) => line.replace(/\/\/.*$/, '').trim())
        .filter((line) => line.startsWith('allow '));
}

function assertDenyAll(rules, label) {
    assert.match(rules, /^rules_version\s*=\s*'2';/m, `${label}: wajib rules_version 2`);
    const statements = allowStatements(rules);
    assert.ok(statements.length > 0, `${label}: tidak ada pernyataan allow`);
    for (const statement of statements) {
        assert.match(
            statement,
            /^allow\s+[a-z,\s]+:\s*if\s+false;$/,
            `${label}: pernyataan tidak menolak akses -> ${statement}`
        );
    }
    assert.ok(!/if\s+true/.test(rules), `${label}: masih ada aturan "if true"`);
    assert.ok(!/allow\s+write:\s*if\s+request/.test(rules), `${label}: aturan masih bergantung pada request`);
}

function clientPages() {
    const dir = path.join(ROOT, 'public');
    return fs.readdirSync(dir)
        .filter((name) => name.endsWith('.html') || name.endsWith('.js'))
        .map((name) => path.join(dir, name));
}

console.log('Uji aturan Firebase\n');

test('berkas aturan Firestore dan Realtime Database tersedia', () => {
    for (const file of [FIRESTORE, DATABASE, FIREBASE_JSON, FIREBASERC]) {
        assert.ok(fs.existsSync(file), `hilang: ${path.relative(ROOT, file)}`);
    }
});

test('aturan Firestore menolak semua baca/tulis klien', () => {
    const rules = read(FIRESTORE);
    assert.match(rules, /service cloud\.firestore/, 'harus ada service cloud.firestore');
    assert.match(rules, /match \/databases\/\{database\}\/documents/, 'harus menutup semua dokumen');
    assert.match(rules, /match \/\{document=\*\*\}/, 'harus memakai wildcard dokumen');
    assertDenyAll(rules, 'firestore');
});

test('Firebase Storage tidak dipakai sama sekali', () => {
    assert.ok(!fs.existsSync(path.join(ROOT, 'firebase', 'storage.rules')), 'berkas aturan Storage masih ada');
    const config = JSON.parse(read(FIREBASE_JSON));
    assert.ok(!config.storage, 'firebase.json masih memuat blok storage');
    assert.ok(!/storageBucket/.test(read(path.join(ROOT, 'lib', 'api.js'))), 'konfigurasi web masih mengirim storageBucket');
    assert.match(read(path.join(ROOT, 'scripts', 'deploy-firebase-rules.sh')), /fitur berbayar/, 'skrip deploy belum menjelaskan alasan tanpa Storage');
});

test('aturan Realtime Database menolak semua baca/tulis klien', () => {
    const rules = JSON.parse(read(DATABASE));
    assert.deepStrictEqual(rules, { rules: { '.read': false, '.write': false } });
});

test('firebase.json menunjuk ke berkas aturan yang benar', () => {
    const config = JSON.parse(read(FIREBASE_JSON));
    assert.strictEqual(config.firestore.rules, 'firebase/firestore.rules');
    assert.strictEqual(config.database.rules, 'firebase/database.rules.json');
    for (const file of [config.firestore.rules, config.database.rules]) {
        assert.ok(fs.existsSync(path.join(ROOT, file)), `firebase.json menunjuk berkas hilang: ${file}`);
    }
});

test('project default di .firebaserc sama dengan project di lib/config.js', () => {
    const project = JSON.parse(read(FIREBASERC)).projects.default;
    const source = read(CONFIG);
    const match = source.match(/FIREBASE_PROJECT_ID\s*=\s*process\.env\.FIREBASE_PROJECT_ID\s*\|\|\s*'([^']+)'/);
    assert.ok(match, 'FIREBASE_PROJECT_ID tidak ditemukan di lib/config.js');
    assert.strictEqual(project, match[1]);
});

test('klien tidak memuat SDK Firestore maupun Realtime Database', () => {
    const offenders = clientPages().filter((file) => /firebasejs\/[\d.]+\/firebase-(firestore|database|storage)/.test(read(file)));
    assert.deepStrictEqual(
        offenders.map((file) => path.relative(ROOT, file)),
        [],
        'halaman memakai database Firebase; aturan tolak-semua harus ditinjau'
    );
});

test('skrip deploy tersedia dan terhubung ke package.json', () => {
    const deploy = path.join(ROOT, 'scripts', 'deploy-firebase-rules.sh');
    assert.ok(fs.existsSync(deploy), 'skrip deploy hilang');
    const mode = fs.statSync(deploy).mode;
    assert.ok((mode & 0o111) !== 0, 'skrip deploy belum bisa dieksekusi (chmod +x)');
    const pkg = JSON.parse(read(path.join(ROOT, 'package.json')));
    assert.ok(pkg.scripts['rules:deploy'], 'package.json belum memuat skrip rules:deploy');
    assert.ok(pkg.scripts.test.includes('test-rules.js'), 'test-rules.js belum masuk rantai npm test');
});

console.log(`\n${passed} lulus, ${failed} gagal`);
if (failed > 0) {
    process.exit(1);
}
