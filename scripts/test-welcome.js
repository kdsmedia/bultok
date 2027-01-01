const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createWelcome, GREETINGS } = require('../lib/welcome');

let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        passed += 1;
        console.log(`  ok   ${name}`);
    } catch (err) {
        failed += 1;
        console.log(`  FAIL ${name}\n       ${err.message}`);
    }
}

function tempDir(label) {
    return fs.mkdtempSync(path.join(os.tmpdir(), `bultok-welcome-${label}-`));
}

function makeEngine(label, options = {}) {
    const chats = [];
    const events = [];
    const engine = createWelcome({
        dataDir: tempDir(label),
        duplicateWindowMs: 40,
        sendChat: async (text) => {
            chats.push(text);
        },
        emit: (payload) => events.push(payload),
        synthesize: async (text) => `/tmp/${text.length}.mp3`,
        log: () => {},
        ...options
    });
    engine.updateSettings({ chatGapMs: 0 });
    return { engine, chats, events };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeout = 1500) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
        if (predicate()) {
            return true;
        }
        await sleep(20);
    }
    return false;
}

function viewer(id, nickname, uniqueId = `handle${id}`) {
    return { userId: String(id), nickname, uniqueId };
}

function speaks(events) {
    return events.filter((event) => event.type === 'speak');
}

async function main() {
    console.log('Uji fitur sambutan otomatis\n');

    await test('database 200 kalimat unik dengan placeholder {name}', () => {
        assert.strictEqual(GREETINGS.length, 200);
        assert.strictEqual(new Set(GREETINGS).size, 200);
        GREETINGS.forEach((line, index) => {
            assert.ok(line.includes('{name}'), `kalimat ke-${index + 1} tanpa {name}`);
        });
    });

    await test('memakai nama tampilan, bukan username', async () => {
        const { engine, chats, events } = makeEngine('nama');
        engine.greet({ userId: '1', nickname: 'Budi Santoso', uniqueId: 'budi_123' });
        await waitFor(() => chats.length === 1);
        assert.strictEqual(chats.length, 1);
        assert.ok(chats[0].startsWith('Halo Budi Santoso'), chats[0]);
        assert.ok(!chats[0].includes('budi_123'));
        await waitFor(() => speaks(events).length === 1);
        assert.strictEqual(speaks(events)[0].text, chats[0], 'audio harus membacakan kalimat yang sama');
    });

    await test('200 penonton mendapat 200 kalimat berbeda', async () => {
        const { engine, chats } = makeEngine('pool', { maxQueue: 30 });
        for (let i = 1; i <= 200; i++) {
            engine.greet(viewer(i, `Penonton ${i}`));
            if (i % 5 === 0) {
                await waitFor(() => chats.length >= i, 2000);
            }
        }
        await waitFor(() => chats.length === 200, 5000);
        assert.strictEqual(chats.length, 200);
        const unique = new Set(chats.map((text, index) => text.replace(`Penonton ${index + 1}`, '{nama}')));
        assert.strictEqual(unique.size, 200, 'tidak boleh ada kalimat berulang sebelum pool habis');
        assert.strictEqual(engine.stats().used, 200);
        assert.strictEqual(engine.stats().remaining, 0);
    });

    await test('kalimat ke-201 mengacak ulang dan tidak mengulang kalimat terakhir', async () => {
        const { engine, chats } = makeEngine('ulang', { maxQueue: 30 });
        for (let i = 1; i <= 200; i++) {
            engine.greet(viewer(i, `Orang ${i}`));
            if (i % 5 === 0) {
                await waitFor(() => chats.length >= i, 2000);
            }
        }
        await waitFor(() => chats.length === 200, 5000);
        engine.greet(viewer(201, 'Orang 201'));
        await waitFor(() => chats.length === 201);
        const last = chats[199].replace('Orang 200', 'Orang 201');
        assert.notStrictEqual(chats[200], last);
        assert.strictEqual(engine.stats().used, 1);
    });

    await test('event bergabung ganda hanya satu sambutan', async () => {
        const { engine, chats, events } = makeEngine('ganda');
        const user = viewer(7, 'Siti');
        engine.greet(user);
        engine.greet(user);
        engine.greet(user);
        await waitFor(() => chats.length >= 1);
        await sleep(120);
        assert.strictEqual(chats.length, 1);
        assert.strictEqual(speaks(events).length, 1);
    });

    await test('masuk ulang tidak disapa bila opsi mati', async () => {
        const { engine, chats } = makeEngine('rejoin-off');
        const user = viewer(8, 'Andi');
        engine.greet(user);
        await waitFor(() => chats.length === 1);
        await sleep(80);
        const again = engine.greet(user);
        assert.strictEqual(again.greeted, false);
        assert.strictEqual(again.reason, 'sudah pernah disapa');
        await sleep(120);
        assert.strictEqual(chats.length, 1);
    });

    await test('masuk ulang disapa lagi dengan kalimat berbeda bila opsi hidup', async () => {
        const { engine, chats } = makeEngine('rejoin-on');
        engine.updateSettings({ onRejoin: true });
        const user = viewer(9, 'Rina');
        engine.greet(user);
        await waitFor(() => chats.length === 1);
        await sleep(80);
        engine.greet(user);
        await waitFor(() => chats.length === 2);
        assert.strictEqual(chats.length, 2);
        assert.notStrictEqual(chats[0], chats[1]);
        assert.strictEqual(engine.stats().rejoins, 1);
    });

    await test('nama kosong memakai nama alternatif lalu tanpa nama', async () => {
        const { engine, chats } = makeEngine('fallback');
        engine.greet({ userId: '10', nickname: '', displayName: 'Siti Aminah', uniqueId: 'siti99' });
        await waitFor(() => chats.length === 1);
        assert.ok(chats[0].includes('Siti Aminah'), chats[0]);

        engine.greet({ userId: '11', nickname: '   ', displayName: '', uniqueId: 'tanpa_nama' });
        await waitFor(() => chats.length === 2);
        assert.ok(chats[1].includes('kamu'), chats[1]);
        assert.ok(!chats[1].includes('tanpa_nama'));
    });

    await test('jeda sambutan menunda pengiriman chat', async () => {
        const { engine, chats } = makeEngine('jeda');
        engine.updateSettings({ delay: 1 });
        engine.greet(viewer(12, 'Joko'));
        await sleep(300);
        assert.strictEqual(chats.length, 0, 'chat belum boleh terkirim');
        await waitFor(() => chats.length === 1, 2500);
        assert.strictEqual(chats.length, 1);
    });

    await test('fitur bisa dimatikan total', async () => {
        const { engine, chats, events } = makeEngine('mati');
        engine.updateSettings({ enabled: false });
        const result = engine.greet(viewer(13, 'Dewi'));
        assert.strictEqual(result.greeted, false);
        await sleep(150);
        assert.strictEqual(chats.length, 0);
        assert.strictEqual(speaks(events).length, 0);
    });

    await test('bunyi halo (mp3) aktif secara bawaan dan bisa dimatikan', async () => {
        const { engine } = makeEngine('bunyi-halo');
        assert.strictEqual(engine.settings().joinSound, true);
        engine.updateSettings({ joinSound: false });
        assert.strictEqual(engine.settings().joinSound, false);
        engine.updateSettings({ joinSound: 'true' });
        assert.strictEqual(engine.settings().joinSound, true);
    });

    await test('suara bisa dimatikan tanpa mematikan chat', async () => {
        const { engine, chats, events } = makeEngine('tanpa-suara');
        engine.updateSettings({ voice: false });
        engine.greet(viewer(14, 'Bayu'));
        await waitFor(() => chats.length === 1);
        await sleep(100);
        assert.strictEqual(speaks(events).length, 0);
    });

    await test('chat bisa dimatikan tanpa mematikan suara', async () => {
        const { engine, chats, events } = makeEngine('tanpa-chat');
        engine.updateSettings({ chat: false });
        engine.greet(viewer(15, 'Nia'));
        await waitFor(() => speaks(events).length === 1);
        assert.strictEqual(chats.length, 0);
        assert.strictEqual(engine.stats().messagesSent, 0);
    });

    await test('antrean dibatasi saat banyak penonton masuk bersamaan', async () => {
        const { engine, chats } = makeEngine('antrean');
        engine.updateSettings({ maxQueue: 2, chatGapMs: 5000 });
        for (let i = 1; i <= 5; i++) {
            engine.greet(viewer(100 + i, `Ramai ${i}`));
        }
        const stats = engine.stats();
        assert.strictEqual(stats.dropped, 2, 'kelebihan antrean harus dibuang');
        assert.ok(stats.queueLength <= 2);
        await waitFor(() => chats.length >= 1, 1000);
        assert.ok(chats.length >= 1);
    });

    await test('statistik pesan dan audio tercatat', async () => {
        const { engine, chats, events } = makeEngine('statistik');
        engine.greet(viewer(16, 'Tono'));
        await waitFor(() => speaks(events).length === 1);
        const speak = speaks(events)[0];
        engine.finishSpeaking(speak.id, true);
        engine.greet(viewer(17, 'Tini'));
        await waitFor(() => speaks(events).length === 2);
        engine.finishSpeaking(speaks(events)[1].id, false);
        const stats = engine.stats();
        assert.strictEqual(stats.messagesSent, 2);
        assert.strictEqual(stats.audioOk, 1);
        assert.strictEqual(stats.audioFailed, 1);
        assert.strictEqual(stats.greeted, 2);
        assert.strictEqual(chats.length, 2);
    });

    await test('kegagalan kirim chat tidak menghentikan sambutan', async () => {
        const { engine, events } = makeEngine('chat-gagal', {
            sendChat: async () => {
                throw new Error('diblokir platform');
            }
        });
        engine.greet(viewer(18, 'Sari'));
        await waitFor(() => speaks(events).length === 1);
        const stats = engine.stats();
        assert.strictEqual(stats.messagesSent, 0);
        assert.strictEqual(stats.chatFailed, 1);
        assert.strictEqual(stats.audioOk + stats.audioFailed, 0);
        assert.strictEqual(speaks(events).length, 1, 'suara tetap dibacakan');
    });

    await test('mesin suara server gagal dialihkan ke browser', async () => {
        const { engine, events } = makeEngine('server-gagal', {
            synthesize: async () => {
                throw new Error('jaringan mati');
            }
        });
        engine.updateSettings({ voiceEngine: 'server' });
        engine.greet(viewer(19, 'Wati'));
        await waitFor(() => speaks(events).length === 1);
        assert.strictEqual(speaks(events)[0].voice.engine, 'browser');
        assert.strictEqual(engine.stats().ttsFail, 1);
    });

    await test('mesin suara server mengirim berkas mp3', async () => {
        const { engine, events } = makeEngine('server-ok');
        engine.updateSettings({ voiceEngine: 'server' });
        engine.greet(viewer(20, 'Wawan'));
        await waitFor(() => speaks(events).length === 1);
        const voice = speaks(events)[0].voice;
        assert.strictEqual(voice.engine, 'server');
        assert.ok(String(voice.url).startsWith('/tts/'), voice.url);
    });

    await test('tes suara memakai gender yang diminta', async () => {
        const { engine, events } = makeEngine('tes-suara');
        engine.testVoice('male');
        engine.testVoice('female');
        const list = speaks(events);
        assert.strictEqual(list.length, 2);
        assert.strictEqual(list[0].voice.gender, 'male');
        assert.strictEqual(list[1].voice.gender, 'female');
    });

    await test('pengaturan suara (volume, kecepatan, nada) ikut terkirim', async () => {
        const { engine, events } = makeEngine('pengaturan-suara');
        engine.updateSettings({ volume: 60, rate: 1.3, pitch: 1.4, voiceGender: 'female' });
        engine.greet(viewer(21, 'Laras'));
        await waitFor(() => speaks(events).length === 1);
        const voice = speaks(events)[0].voice;
        assert.strictEqual(voice.volume, 60);
        assert.strictEqual(voice.rate, 1.3);
        assert.strictEqual(voice.pitch, 1.4);
        assert.strictEqual(voice.gender, 'female');
    });

    await test('anti duplikat per akun memberi kalimat berbeda', async () => {
        const { engine, chats } = makeEngine('anti-duplikat');
        engine.updateSettings({ onRejoin: true });
        const user = viewer(22, 'Dimas');
        for (let i = 0; i < 3; i++) {
            engine.greet(user);
            await sleep(80);
        }
        await waitFor(() => chats.length === 3);
        assert.strictEqual(new Set(chats).size, 3, 'satu akun tidak boleh dapat kalimat sama');
    });

    await test('pratinjau tidak menghabiskan pool', async () => {
        const { engine, events } = makeEngine('pratinjau');
        const before = engine.stats().used;
        const result = engine.preview({ name: 'Budi' });
        assert.ok(result.text.includes('Budi'));
        assert.strictEqual(engine.stats().used, before);
        await waitFor(() => speaks(events).length === 1);
    });

    await test('reset pool mengembalikan daftar ke awal', async () => {
        const { engine, chats } = makeEngine('reset');
        engine.greet(viewer(23, 'Ari'));
        await waitFor(() => chats.length === 1);
        const stats = engine.resetPool();
        assert.strictEqual(stats.used, 0);
        assert.strictEqual(stats.remaining, 200);
        assert.strictEqual(stats.greeted, 0);
    });

    await test('status tersimpan setelah server dimulai ulang', async () => {
        const dataDir = tempDir('simpan');
        let sent = 0;
        const options = {
            dataDir,
            sendChat: async () => {
                sent += 1;
            },
            emit: () => {},
            synthesize: async () => '/tmp/a.mp3',
            log: () => {}
        };
        const first = createWelcome(options);
        first.updateSettings({ chatGapMs: 0 });
        first.greet(viewer(24, 'Sari'));
        first.greet(viewer(25, 'Sari Dua'));
        await waitFor(() => sent === 2, 2000);
        await sleep(500);
        const second = createWelcome(options);
        assert.strictEqual(second.stats().used, 2);
        assert.strictEqual(second.stats().greeted, 2);
        assert.strictEqual(second.greet(viewer(24, 'Sari')).greeted, false);
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
