const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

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

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert(start !== -1, `fungsi ${name} tidak ada di index.html`);

    let parens = 0;
    let bodyStart = -1;
    for (let i = source.indexOf('(', start); i < source.length; i += 1) {
        if (source[i] === '(') {
            parens += 1;
        } else if (source[i] === ')') {
            parens -= 1;
            if (parens === 0) {
                bodyStart = source.indexOf('{', i);
                break;
            }
        }
    }
    assert(bodyStart !== -1, `badan fungsi ${name} tidak ditemukan`);

    let depth = 0;
    for (let i = bodyStart; i < source.length; i += 1) {
        if (source[i] === '{') {
            depth += 1;
        } else if (source[i] === '}') {
            depth -= 1;
            if (depth === 0) {
                return source.slice(start, i + 1);
            }
        }
    }
    throw new Error(`fungsi ${name} tidak lengkap`);
}

function buildHelpers() {
    const source = [
        'const MUSIC_DEFAULT = { url: "", videoId: "", on: false, volume: 60 };',
        extractFunction(html, 'clampMusicVolume'),
        extractFunction(html, 'parseYouTubeId'),
        'return { clampMusicVolume, parseYouTubeId };'
    ].join('\n');
    return new Function(source)();
}

async function runtimeSuite(options = {}) {
    const start = html.indexOf('// ---------- Musik latar YouTube ----------');
    assert(start !== -1, 'blok musik tidak ditemukan');
    const end = html.indexOf('initMusic();', start);
    assert(end !== -1, 'initMusic() tidak dipanggil di blok musik');
    const block = html.slice(start, end + 'initMusic();'.length);

    function makeElement(id) {
        return {
            id,
            value: '',
            textContent: '',
            checked: false,
            dataset: {},
            handlers: {},
            classList: {
                classes: new Set(),
                add(name) {
                    this.classes.add(name);
                },
                remove(name) {
                    this.classes.delete(name);
                },
                toggle(name, force) {
                    if (force) {
                        this.classes.add(name);
                    } else {
                        this.classes.delete(name);
                    }
                },
                contains(name) {
                    return this.classes.has(name);
                }
            },
            addEventListener(type, handler) {
                this.handlers[type] = handler;
            },
            fire(type, event) {
                if (this.handlers[type]) {
                    this.handlers[type](event || {});
                }
            }
        };
    }

    const elements = new Map();
    const documentHandlers = {};
    const appendedScripts = [];
    const storage = new Map(options.storage || []);
    const sent = [];

    // id yang boleh kosong: getElementById mengembalikan null sampai elemen benar-benar dibuat
    const lazyIds = new Set(['youtubeIframeApi']);

    const fakeDocument = {
        getElementById(id) {
            if (!elements.has(id)) {
                if (lazyIds.has(id)) {
                    return null;
                }
                elements.set(id, makeElement(id));
            }
            return elements.get(id);
        },
        querySelectorAll() {
            return [];
        },
        addEventListener(type, handler) {
            documentHandlers[type] = handler;
        },
        createElement() {
            return { id: '', src: '', async: false };
        },
        head: {
            appendChild(node) {
                appendedScripts.push(node);
                if (node.id) {
                    elements.set(node.id, node);
                }
                return node;
            }
        }
    };

    const fakeWindow = {
        YT: undefined,
        onYouTubeIframeAPIReady: null,
        confirm: () => true
    };

    const fakeLocalStorage = {
        getItem: (key) => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key),
        key: (index) => (index >= 0 && index < storage.size ? Array.from(storage.keys())[index] : null),
        get length() {
            return storage.size;
        }
    };

    const runner = new Function(
        'document',
        'window',
        'localStorage',
        'location',
        'setStatus',
        'sendMessage',
        'applyOutputVolume',
        'applyBackground',
        'backgroundSelect',
        'enableBackground',
        'DEFAULT_OUTPUT_VOLUME',
        `${block}\nreturn { state: () => musicState, readMusicSettings, saveMusicSettings, commitMusicUrl, setMusicOn, playMusic, stopMusic, resetAllSettings };`
    );

    const api = runner(
        fakeDocument,
        fakeWindow,
        fakeLocalStorage,
        { origin: 'http://localhost' },
        (text) => sent.push({ type: 'status', text }),
        (payload) => sent.push(payload),
        () => {},
        () => {},
        null,
        null,
        100
    );

    function installYouTube() {
        const players = [];
        function Player(target, config) {
            const self = this;
            this.target = target;
            this.config = config;
            this.calls = [];
            this.videoId = config.videoId;
            this.state = -1;
            this.setVolume = (value) => self.calls.push(['setVolume', value]);
            this.setLoop = (value) => self.calls.push(['setLoop', value]);
            this.playVideo = () => {
                self.calls.push(['playVideo']);
                self.state = 1;
            };
            this.pauseVideo = () => self.calls.push(['pauseVideo']);
            this.stopVideo = () => self.calls.push(['stopVideo']);
            this.loadVideoById = (id) => {
                self.calls.push(['loadVideoById', id]);
                self.videoId = id;
            };
            this.getVideoData = () => ({ video_id: self.videoId });
            this.getPlayerState = () => self.state;
            players.push(this);
        }
        fakeWindow.YT = { Player, PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 } };
        return players;
    }

    return { api, elements, documentHandlers, appendedScripts, storage, sent, fakeWindow, installYouTube };
}

async function run() {
    const helpers = buildHelpers();

    await test('tab dan panel musik ada di menu pengaturan', () => {
        assert(/data-tab="music"/.test(html), 'tab Musik tidak ada');
        assert(/data-pane="music"/.test(html), 'panel musik tidak ada');
        assert(/Musik Latar \(YouTube\)/.test(html), 'judul panel musik tidak ada');
    });

    await test('kontrol musik lengkap', () => {
        for (const id of [
            'musicUrl',
            'musicSaveUrl',
            'musicToggle',
            'musicVolume',
            'musicVolumeValue',
            'musicSaveAll',
            'musicReset',
            'musicRepeat',
            'musicBadge',
            'musicError'
        ]) {
            assert(html.includes(`id="${id}"`), `kontrol ${id} tidak ada`);
        }
        assert(/id="musicVolume"[^>]*min="0"[^>]*max="100"/.test(html), 'slider volume bukan 0-100');
        assert(/id="musicVolumeValue"[^>]*>60%</.test(html), 'label volume awal tidak ada');
    });

    await test('URL YouTube dikenali dari berbagai bentuk', () => {
        const cases = [
            ['https://youtu.be/WA0d9LV7FnQ?is=lVlUtDHHzhslLdyd', 'WA0d9LV7FnQ'],
            ['https://youtu.be/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
            ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
            ['https://www.youtube.com/watch?list=PL123&v=dQw4w9WgXcQ&t=30s', 'dQw4w9WgXcQ'],
            ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share', 'dQw4w9WgXcQ'],
            ['https://youtube.com/shorts/abcdefghijk?si=xyz', 'abcdefghijk'],
            ['https://www.youtube.com/live/abcdefghijk', 'abcdefghijk'],
            ['https://www.youtube.com/embed/abcdefghijk', 'abcdefghijk'],
            ['https://www.youtube-nocookie.com/embed/abcdefghijk', 'abcdefghijk'],
            ['dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
            ['  https://youtu.be/dQw4w9WgXcQ  ', 'dQw4w9WgXcQ']
        ];
        for (const [url, expected] of cases) {
            assert.strictEqual(helpers.parseYouTubeId(url), expected, `gagal untuk ${url}`);
        }
    });

    await test('URL tidak valid ditolak', () => {
        const invalid = [
            '',
            '   ',
            'bukan url',
            'https://example.com/watch?v=dQw4w9WgXcQ',
            'https://youtu.be/terlalupendek',
            'https://www.youtube.com/watch?v=',
            'https://www.youtube.com/playlist?list=PL123',
            null,
            undefined
        ];
        for (const url of invalid) {
            assert.strictEqual(helpers.parseYouTubeId(url), '', `seharusnya ditolak: ${url}`);
        }
    });

    await test('volume musik dijepit 0-100', () => {
        assert.strictEqual(helpers.clampMusicVolume(0), 0);
        assert.strictEqual(helpers.clampMusicVolume(55), 55);
        assert.strictEqual(helpers.clampMusicVolume(100), 100);
        assert.strictEqual(helpers.clampMusicVolume(180), 100);
        assert.strictEqual(helpers.clampMusicVolume(-20), 0);
        assert.strictEqual(helpers.clampMusicVolume('42'), 42);
        assert.strictEqual(helpers.clampMusicVolume(null), 60, 'null harus jadi default 60');
        assert.strictEqual(helpers.clampMusicVolume(''), 60, 'string kosong harus jadi default');
        assert.strictEqual(helpers.clampMusicVolume('abc'), 60, 'NaN harus jadi default');
    });

    await test('memakai IFrame Player API resmi YouTube', () => {
        assert(html.includes('https://www.youtube.com/iframe_api'), 'skrip iframe_api tidak dimuat');
        assert(/window\.YT\.Player\('musicPlayer'/.test(html), 'pemutar tidak dibuat dari YT.Player');
        assert(/window\.onYouTubeIframeAPIReady/.test(html), 'callback API YouTube tidak ada');
        assert(/loop:\s*1/.test(html) && /playlist:\s*videoId/.test(html), 'musik tidak mengulang otomatis');
        assert(/origin:\s*location\.origin/.test(html), 'origin pemutar tidak diatur');
    });

    await test('pemutar tersembunyi tanpa mengganggu tampilan', () => {
        assert(/id="musicPlayerShell"/.test(html), 'wadah pemutar tidak ada');
        assert(/\.music-player-shell\s*\{[^}]*position:\s*fixed/.test(html), 'wadah pemutar tidak fixed');
        assert(/\.music-player-shell\s*\{[^}]*left:\s*-9999px/.test(html), 'pemutar tidak digeser keluar layar');
        assert(/\.music-player-shell\s*\{[^}]*pointer-events:\s*none/.test(html), 'pemutar masih menangkap klik');
    });

    await test('satu pemutar saja (tidak dobel)', () => {
        const creations = html.match(/new window\.YT\.Player\(/g) || [];
        assert.strictEqual(creations.length, 1, `pemutar dibuat ${creations.length} kali`);
        assert(/if \(musicPlayer \|\| !musicApiReady/.test(html), 'tidak ada penjaga pemutar tunggal');
        const scriptTags = html.match(/script\.id = 'youtubeIframeApi'/g) || [];
        assert.strictEqual(scriptTags.length, 1, 'skrip API bisa dimuat berkali-kali');
        assert(
            /if \(musicApiLoading \|\| document\.getElementById\('youtubeIframeApi'\)\)/.test(html),
            'skrip API tidak dijaga agar tidak dobel'
        );
    });

    await test('volume diterapkan langsung tanpa memulai ulang', () => {
        assert(
            /el\.volume\.addEventListener\('input'[\s\S]{0,400}setVolume\(musicState\.volume\)/.test(html),
            'slider volume tidak memanggil setVolume'
        );
        assert(/volumeValue\.textContent = `\$\{musicState\.volume\}%`/.test(html), 'persentase volume tidak diperbarui');
    });

    await test('ON memutar dan OFF menghentikan musik', () => {
        assert(/function setMusicOn\(on\)/.test(html), 'fungsi setMusicOn tidak ada');
        assert(/musicState\.on = Boolean\(on\) && Boolean\(musicState\.videoId\)/.test(html), 'status ON tidak divalidasi');
        assert(/if \(musicState\.on\) \{\s*showMusicError\(''\);\s*playMusic\(\);/.test(html), 'ON tidak memutar musik');
        assert(/pauseVideo\(\)/.test(html), 'OFF tidak menghentikan musik');
        assert(/badge\.textContent = musicState\.on \? 'Aktif' : 'Mati'/.test(html), 'status ON/OFF tidak terlihat');
    });

    await test('pengaturan disimpan dan dipulihkan', () => {
        assert(/const MUSIC_KEY = 'bultok:music'/.test(html), 'kunci penyimpanan tidak ada');
        assert(/localStorage\.setItem\(MUSIC_KEY, JSON\.stringify\(musicState\)\)/.test(html), 'pengaturan tidak disimpan');
        assert(/JSON\.parse\(localStorage\.getItem\(MUSIC_KEY\)/.test(html), 'pengaturan tidak dibaca ulang');
        assert(/function initMusic\(\)[\s\S]{0,200}musicState = readMusicSettings\(\)/.test(html), 'pengaturan tidak dipulihkan saat dibuka');
        assert(/initMusic\(\);/.test(html), 'initMusic tidak dipanggil');
        assert(
            /url: url \|\| \(videoId \? `https:\/\/youtu\.be\/\$\{videoId\}` : ''\)/.test(html),
            'URL tidak dipulihkan bersama video'
        );
    });

    await test('reset memakai konfirmasi dan menghapus semua pengaturan', () => {
        assert(/window\.confirm\('Hapus semua pengaturan tersimpan/.test(html), 'tidak ada dialog konfirmasi');
        assert(/key\.indexOf\('bultok:'\) === 0/.test(html), 'kunci bultok tidak disapu');
        assert(/localStorage\.removeItem\(key\)/.test(html), 'kunci tidak dihapus');
        assert(/musicState = \{ \.\.\.MUSIC_DEFAULT \}/.test(html), 'musik tidak dikembalikan ke default');
        assert(/stopMusic\(\)/.test(html), 'musik tidak dihentikan saat reset');
        assert(/type: 'welcome-set', settings: \{ \.\.\.WELCOME_DEFAULT_SETTINGS \}/.test(html), 'sambutan tidak direset');
        assert(/id="musicReset"/.test(html), 'tombol reset tidak ada');
    });

    await test('kesalahan pemutaran dijelaskan', () => {
        for (const code of ['100:', '101:', '150:', '2:', '5:']) {
            assert(html.includes(code), `pesan error kode ${code} tidak ada`);
        }
        assert(/onError: function \(event\)/.test(html), 'event onError tidak ditangani');
        assert(/classList\.add\('show'\)/.test(html), 'pesan error tidak ditampilkan');
    });

    await test('musik tetap jalan saat pindah tab', () => {
        assert(/document\.addEventListener\('pointerdown', resumeMusicOnGesture/.test(html), 'tidak ada pemulihan setelah gestur');
        assert(/PlayerState\.PLAYING/.test(html), 'status pemutaran tidak dipantau');
        assert(
            /PlayerState\.ENDED[\s\S]{0,140}musicState\.repeat[\s\S]{0,80}playVideo\(\)/.test(html),
            'musik berhenti di akhir video'
        );
    });

    await test('alur nyata: simpan URL lalu putar lewat pemutar YouTube', async () => {
        const ctx = await runtimeSuite();

        ctx.elements.get('musicUrl').value = 'https://youtu.be/WA0d9LV7FnQ?is=lVlUtDHHzhslLdyd';
        ctx.elements.get('musicSaveUrl').fire('click');

        assert.strictEqual(ctx.api.state().videoId, 'WA0d9LV7FnQ', 'video tidak tersimpan');
        assert(ctx.storage.has('bultok:music'), 'pengaturan tidak tersimpan di localStorage');
        assert.strictEqual(ctx.elements.get('musicError').classList.contains('show'), false, 'error palsu muncul');

        const toggle = ctx.elements.get('musicToggle');
        toggle.checked = true;
        toggle.fire('change');

        const script = ctx.appendedScripts.find((node) => node.src === 'https://www.youtube.com/iframe_api');
        assert(script, 'skrip API YouTube tidak dimuat saat ON');

        const players = ctx.installYouTube();
        assert.strictEqual(players.length, 0, 'pemutar dibuat sebelum API siap');

        ctx.fakeWindow.onYouTubeIframeAPIReady();

        assert.strictEqual(players.length, 1, 'pemutar tidak dibuat tepat satu kali');
        assert.strictEqual(players[0].target, 'musicPlayer', 'pemutar tidak memakai wadah tersembunyi');
        assert.strictEqual(players[0].config.videoId, 'WA0d9LV7FnQ', 'video yang dimuat salah');
        assert.strictEqual(players[0].config.playerVars.loop, 1, 'musik tidak diulang');
        assert.strictEqual(players[0].config.playerVars.controls, 0, 'kontrol video tidak disembunyikan');
        assert.strictEqual(players[0].config.playerVars.origin, 'http://localhost', 'origin pemutar salah');

        players[0].config.events.onReady();
        const calls = players[0].calls.map((call) => call[0]);
        assert(calls.includes('playVideo'), 'musik tidak diputar setelah ON');
        assert(calls.includes('setVolume'), 'volume tidak diterapkan');
        assert.strictEqual(ctx.elements.get('musicBadge').textContent, 'Aktif', 'badge tidak menunjukkan aktif');

        const slider = ctx.elements.get('musicVolume');
        slider.value = '35';
        slider.fire('input');
        const volumes = players[0].calls.filter((call) => call[0] === 'setVolume');
        assert.strictEqual(volumes[volumes.length - 1][1], 35, 'volume tidak berubah langsung');
        assert.strictEqual(ctx.elements.get('musicVolumeValue').textContent, '35%', 'label volume tidak ikut');

        toggle.checked = false;
        toggle.fire('change');
        assert(players[0].calls.some((call) => call[0] === 'pauseVideo'), 'OFF tidak menghentikan musik');
        assert.strictEqual(ctx.elements.get('musicBadge').textContent, 'Mati', 'badge tidak menunjukkan mati');
    });

    await test('alur nyata: pengaturan dipulihkan setelah halaman dibuka ulang', async () => {
        const first = await runtimeSuite();
        first.installYouTube();
        first.elements.get('musicUrl').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30';
        first.elements.get('musicSaveUrl').fire('click');
        first.elements.get('musicToggle').checked = true;
        first.elements.get('musicToggle').fire('change');
        first.elements.get('musicSaveAll').fire('click');

        const stored = first.storage.get('bultok:music');
        assert(stored && stored.includes('"on":true'), 'status ON tidak tersimpan');

        const second = await runtimeSuite({ storage: Array.from(first.storage.entries()) });
        assert.strictEqual(second.api.state().videoId, 'dQw4w9WgXcQ', 'video tidak dipulihkan');
        assert.strictEqual(second.api.state().on, true, 'status ON tidak dipulihkan');
        assert.strictEqual(
            second.elements.get('musicUrl').value,
            'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30',
            'URL tidak dipulihkan di kolom isian'
        );
        assert.strictEqual(second.elements.get('musicToggle').checked, true, 'tombol ON tidak aktif lagi');
        assert.strictEqual(second.elements.get('musicBadge').textContent, 'Aktif', 'badge tidak aktif setelah dibuka ulang');
        const script = second.appendedScripts.find((node) => node.src === 'https://www.youtube.com/iframe_api');
        assert(script, 'musik tidak dimuat otomatis saat dibuka ulang');
    });

    await test('alur nyata: reset menghentikan musik dan mengosongkan penyimpanan', async () => {
        const ctx = await runtimeSuite({
            storage: [
                ['bultok:music', JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', on: true, volume: 40, repeat: false })],
                ['bultok:username', 'kdsmedia'],
                ['bultok:output-volume', '80']
            ]
        });
        const players = ctx.installYouTube();
        assert.strictEqual(ctx.api.state().on, true, 'musik tidak aktif dari penyimpanan');
        ctx.fakeWindow.onYouTubeIframeAPIReady();
        assert.strictEqual(players.length, 1, 'pemutar tidak siap');

        ctx.elements.get('musicReset').fire('click');

        assert.strictEqual(ctx.api.state().on, false, 'musik masih aktif setelah reset');
        assert.strictEqual(ctx.api.state().videoId, '', 'video masih tersimpan setelah reset');
        assert(
            players[0].calls.some((call) => call[0] === 'pauseVideo' || call[0] === 'stopVideo'),
            'pemutar tidak dihentikan saat reset'
        );
        assert.strictEqual(ctx.storage.size, 0, `masih ada ${ctx.storage.size} kunci tersimpan`);
        const welcomeSet = ctx.sent.find((message) => message.type === 'welcome-set');
        assert(welcomeSet, 'pengaturan sambutan tidak dikirim ulang ke server');
        assert.strictEqual(welcomeSet.settings.voiceGender, 'random', 'gender suara tidak kembali ke acak');
        assert.strictEqual(welcomeSet.settings.maxQueue, 6, 'batas antrean tidak kembali ke 6');
        assert(ctx.sent.some((message) => message.type === 'welcome-reset'), 'antrean sambutan tidak direset');
        assert.strictEqual(ctx.elements.get('musicBadge').textContent, 'Mati', 'badge tidak kembali mati');
        assert.strictEqual(ctx.elements.get('musicVolumeValue').textContent, '60%', 'volume tidak kembali 60%');
        assert.strictEqual(ctx.elements.get('musicUrl').value, '', 'kolom URL tidak dikosongkan');
        assert.strictEqual(ctx.api.state().repeat, true, 'repeat tidak kembali aktif');
        assert.strictEqual(ctx.elements.get('musicRepeat').checked, true, 'sakelar repeat tidak kembali aktif');
    });

    await test('sakelar repeat tersedia dan bisa dimatikan', () => {
        assert(/id="musicRepeat"/.test(html), 'sakelar repeat tidak ada');
        assert(/Ulang otomatis \(repeat\)/.test(html), 'label sakelar repeat tidak ada');
        assert(/MUSIC_DEFAULT = \{[^}]*repeat: true/.test(html), 'repeat tidak aktif secara default');
        assert(/repeat: raw\.repeat !== false/.test(html), 'status repeat tidak dibaca dari penyimpanan');
        assert(/setMusicRepeat\(el\.repeat\.checked\)/.test(html), 'sakelar repeat tidak terhubung');
        assert(/setLoop\(Boolean\(musicState\.repeat\)\)/.test(html), 'pemutar tidak menerima status repeat');
    });

    await test('alur nyata: repeat bisa dimatikan dan diingat', async () => {
        const ctx = await runtimeSuite();
        ctx.elements.get('musicUrl').value = 'https://youtu.be/dQw4w9WgXcQ';
        ctx.elements.get('musicSaveUrl').fire('click');
        ctx.elements.get('musicToggle').checked = true;
        ctx.elements.get('musicToggle').fire('change');

        const players = ctx.installYouTube();
        ctx.fakeWindow.onYouTubeIframeAPIReady();
        players[0].config.events.onReady();

        assert.strictEqual(ctx.api.state().repeat, true, 'repeat tidak aktif secara default');
        assert(
            players[0].calls.some((call) => call[0] === 'setLoop' && call[1] === true),
            'setLoop(true) tidak dipanggil saat siap'
        );

        players[0].config.events.onStateChange({ data: 0 });
        assert(
            players[0].calls.filter((call) => call[0] === 'playVideo').length >= 2,
            'video tidak diulang saat repeat aktif'
        );

        const repeat = ctx.elements.get('musicRepeat');
        repeat.checked = false;
        repeat.fire('change');
        assert.strictEqual(ctx.api.state().repeat, false, 'status repeat tidak berubah');
        assert(
            players[0].calls.some((call) => call[0] === 'setLoop' && call[1] === false),
            'setLoop(false) tidak dipanggil'
        );

        const before = players[0].calls.filter((call) => call[0] === 'playVideo').length;
        players[0].config.events.onStateChange({ data: 0 });
        assert.strictEqual(
            players[0].calls.filter((call) => call[0] === 'playVideo').length,
            before,
            'video masih diulang padahal repeat mati'
        );

        ctx.elements.get('musicSaveAll').fire('click');
        assert(ctx.storage.get('bultok:music').includes('"repeat":false'), 'status repeat tidak tersimpan');

        const reloaded = await runtimeSuite({ storage: Array.from(ctx.storage.entries()) });
        assert.strictEqual(reloaded.api.state().repeat, false, 'status repeat tidak dipulihkan');
        assert.strictEqual(reloaded.elements.get('musicRepeat').checked, false, 'sakelar repeat tidak mengikuti simpanan');
    });

    console.log(`\n${passed} lulus, ${failed} gagal`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

run();
