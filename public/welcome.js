/* Panel sambutan otomatis + mesin suara TTS di sisi overlay. */
(function () {
    'use strict';

    const FEMALE_HINTS = [
        'female',
        'wanita',
        'perempuan',
        'gadis',
        'damayanti',
        'andini',
        'dewi',
        'sari',
        'citra',
        'maya',
        'zira',
        'samantha',
        'google bahasa indonesia'
    ];
    const MALE_HINTS = ['male', 'pria', 'laki', 'andika', 'arif', 'budi', 'david', 'rizwan', 'ardi'];

    const els = {};
    let bridge = { sendMessage: function () {}, setStatus: function () {} };
    let currentSettings = {};
    let voices = [];

    const speech = {
        queue: [],
        playing: false,
        audio: null
    };

    const startedAt = Date.now();
    let engineAutoSwitched = false;
    let backend = 'idle';

    function byId(id) {
        return document.getElementById(id);
    }

    function escapeHtml(value) {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function detectGender(voice) {
        const name = String((voice && voice.name) || '').toLowerCase();
        if (FEMALE_HINTS.some(function (hint) {
            return name.indexOf(hint) !== -1;
        })) {
            return 'female';
        }
        if (MALE_HINTS.some(function (hint) {
            return name.indexOf(hint) !== -1;
        })) {
            return 'male';
        }
        return 'unknown';
    }

    function indonesianVoices() {
        const local = voices.filter(function (voice) {
            return /^id/i.test(String(voice.lang || ''));
        });
        return local.length > 0 ? local : voices;
    }

    function pickVoice(gender) {
        const pool = indonesianVoices();
        if (pool.length === 0) {
            return null;
        }
        if (currentSettings.voiceName) {
            const chosen = pool.filter(function (voice) {
                return voice.name === currentSettings.voiceName;
            })[0];
            if (chosen) {
                return chosen;
            }
        }
        const wanted = gender === 'random' ? (Math.random() < 0.5 ? 'male' : 'female') : gender;
        const byGender = pool.filter(function (voice) {
            return detectGender(voice) === wanted;
        });
        if (byGender.length > 0) {
            return byGender[0];
        }
        const known = pool.filter(function (voice) {
            return detectGender(voice) !== 'unknown';
        });
        return known[0] || pool[0];
    }

    function refreshVoices() {
        if (!('speechSynthesis' in window)) {
            voices = [];
            renderVoiceOptions();
            return;
        }
        voices = window.speechSynthesis.getVoices() || [];
        renderVoiceOptions();
    }

    function renderVoiceOptions() {
        if (!els.voiceName) {
            return;
        }
        const pool = indonesianVoices();
        const options = ['<option value="">Otomatis</option>'];
        pool.forEach(function (voice) {
            const gender = detectGender(voice);
            const label = voice.name + (gender === 'unknown' ? '' : gender === 'female' ? ' (wanita)' : ' (pria)');
            options.push('<option value="' + escapeHtml(voice.name) + '">' + escapeHtml(label) + '</option>');
        });
        els.voiceName.innerHTML = options.join('');
        els.voiceName.value = currentSettings.voiceName || '';
        if (els.voiceNote) {
            const engine = currentSettings.voiceEngine === 'server' ? 'server' : 'browser';
            if (engine === 'server' && backend === 'edge') {
                els.voiceNote.textContent =
                    'Mesin server memakai Edge TTS: pria (Ardi) dan wanita (Gadis) asli, siap dipakai OBS.';
            } else if (engine === 'server' && backend === 'drat') {
                els.voiceNote.textContent =
                    'Mesin server memakai TTS Indonesia lokal: pria (Wibowo/Ardi), wanita (Gadis).';
            } else if (engine === 'server' && backend === 'google') {
                els.voiceNote.textContent =
                    'Edge TTS tidak tersambung, mesin server memakai Google TTS (satu suara). Pria = nada lebih rendah.';
            } else if (engine === 'server') {
                els.voiceNote.textContent = 'Mesin server memakai suara pria (Ardi) atau wanita (Gadis).';
            } else if (pool.length > 0) {
                els.voiceNote.textContent = pool.length + ' suara tersedia di perangkat ini.';
            } else {
                els.voiceNote.textContent =
                    'Belum ada suara di perangkat. Pakai mesin server bila suara browser kosong.';
            }
        }
    }

    function resolveGender(gender) {
        if (gender === 'male' || gender === 'female') {
            return gender;
        }
        return Math.random() < 0.5 ? 'male' : 'female';
    }

    function clamp(value, min, max, fallback) {
        const number = Number(value);
        if (!Number.isFinite(number)) {
            return fallback;
        }
        return Math.min(Math.max(number, min), max);
    }

    // Volume keluaran dari panel pengaturan ikut menurunkan suara TTS
    function outputFactor() {
        if (window.BultokVolume && typeof window.BultokVolume.get === 'function') {
            return clamp(window.BultokVolume.get(), 0, 1, 1);
        }
        return 1;
    }

    function speakNow(item) {
        return new Promise(function (resolve) {
            const voice = item.voice || {};
            const volume = (clamp(voice.volume, 0, 100, 100) / 100) * outputFactor();
            const rate = clamp(voice.rate, 0.5, 2, 1);
            let pitch = clamp(voice.pitch, 0, 2, 1);
            const wanted = resolveGender(voice.gender);
            if (voice.engine === 'server' && voice.url) {
                const audio = new Audio(voice.url);
                audio.volume = volume;
                if (voice.natural) {
                    audio.playbackRate = rate;
                } else {
                    audio.preservesPitch = false;
                    audio.mozPreservesPitch = false;
                    audio.webkitPreservesPitch = false;
                    audio.playbackRate = clamp(rate * (wanted === 'male' ? 0.8 : 1.06), 0.25, 4);
                }
                speech.audio = audio;
                audio.onended = function () {
                    resolve(true);
                };
                audio.onerror = function () {
                    resolve(false);
                };
                audio.play().catch(function () {
                    resolve(false);
                });
                return;
            }

            if (!('speechSynthesis' in window)) {
                resolve(false);
                return;
            }

            const utter = new SpeechSynthesisUtterance(item.text);
            const chosen = pickVoice(wanted);
            if (chosen) {
                utter.voice = chosen;
                utter.lang = chosen.lang;
            } else {
                utter.lang = 'id-ID';
            }
            const voiceGender = chosen ? detectGender(chosen) : 'unknown';
            if (wanted === 'male' && voiceGender !== 'male') {
                pitch = Math.max(0.4, pitch * 0.7);
            } else if (wanted === 'female' && voiceGender === 'male') {
                pitch = Math.min(1.9, pitch * 1.25);
            }
            utter.volume = volume;
            utter.rate = rate;
            utter.pitch = pitch;
            utter.onend = function () {
                resolve(true);
            };
            utter.onerror = function () {
                resolve(false);
            };
            window.speechSynthesis.speak(utter);
        });
    }

    function pump() {
        if (speech.playing) {
            return;
        }
        const next = speech.queue.shift();
        if (!next) {
            renderQueues();
            return;
        }
        speech.playing = true;
        renderQueues();
        speakNow(next).then(function (ok) {
            bridge.sendMessage({ type: 'speak-ended', id: next.id, ok: ok });
            speech.playing = false;
            speech.audio = null;
            renderQueues();
            setTimeout(pump, 320);
        });
    }

    function enqueue(item) {
        if (!item || !item.text) {
            return;
        }
        speech.queue.push(item);
        renderQueues();
        pump();
    }

    function stopAll() {
        speech.queue.length = 0;
        if (speech.audio) {
            speech.audio.pause();
            speech.audio = null;
        }
        if ('speechSynthesis' in window) {
            window.speechSynthesis.cancel();
        }
        renderQueues();
    }

    function showGreeting(text) {
        if (!text || !els.greetingLayer) {
            return;
        }
        const bubble = document.createElement('div');
        bubble.className = 'greeting-bubble';
        bubble.textContent = text;
        els.greetingLayer.appendChild(bubble);

        while (els.greetingLayer.children.length > 2) {
            els.greetingLayer.removeChild(els.greetingLayer.firstElementChild);
        }

        setTimeout(function () {
            bubble.classList.add('out');
            setTimeout(function () {
                bubble.remove();
            }, 420);
        }, 9000);
    }

    function renderHistory(items) {
        if (!els.history) {
            return;
        }
        if (!items || items.length === 0) {
            els.history.innerHTML = '<div class="sp-history-empty">Belum ada sambutan.</div>';
            return;
        }
        els.history.innerHTML = items
            .map(function (item) {
                const date = new Date(item.at);
                const time = Number.isNaN(date.getTime())
                    ? ''
                    : date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
                const mark = item.chat ? '💬' : '🚫';
                return (
                    '<div class="sp-history-item"><span class="sp-history-time">' +
                    escapeHtml(time) +
                    '</span>' +
                    mark +
                    ' ' +
                    escapeHtml(item.text) +
                    '</div>'
                );
            })
            .join('');
    }

    function statCard(label, value) {
        return '<div class="sp-stat"><span>' + escapeHtml(label) + '</span><b>' + escapeHtml(value) + '</b></div>';
    }

    function renderStats(data) {
        if (!els.stats) {
            return;
        }
        els.stats.innerHTML = [
            statCard('Disapa', data.greeted),
            statCard('Terkirim', data.messagesSent),
            statCard('Chat gagal', data.chatFailed),
            statCard('Audio', data.audioOk),
            statCard('Audio gagal', data.audioFailed),
            statCard('Rejoin', data.rejoins),
            statCard('Terpakai', data.used + '/' + data.total),
            statCard('Sisa', data.remaining)
        ].join('');
        if (els.note) {
            els.note.textContent =
                'Kalimat terpakai ' + data.used + ' dari ' + data.total + ' (sisa ' + data.remaining + ').';
        }
        renderHistory(data.history);
    }

    function chip(label, value, tone) {
        return (
            '<span class="sp-chip ' +
            (tone || '') +
            '">' +
            escapeHtml(label) +
            ': <b>' +
            escapeHtml(value) +
            '</b></span>'
        );
    }

    function renderStatus(data) {
        if (!els.status) {
            return;
        }
        const settings = data.settings || {};
        const genderLabel =
            settings.voiceGender === 'male' ? 'Pria' : settings.voiceGender === 'female' ? 'Wanita' : 'Acak';
        const engineLabel = settings.voiceEngine === 'server' ? 'Server' : 'Browser';
        if (els.badge) {
            els.badge.textContent = settings.enabled ? 'Aktif' : 'Nonaktif';
            els.badge.classList.toggle('off', !settings.enabled);
        }
        if (els.voiceBadge) {
            els.voiceBadge.textContent = (settings.voice ? genderLabel : 'Mati') + ' · ' + engineLabel;
            els.voiceBadge.classList.toggle('off', !settings.voice);
        }
        els.status.innerHTML = [
            chip('Sambutan', settings.enabled ? 'Aktif' : 'Nonaktif', settings.enabled ? 'on' : 'off'),
            chip('TTS', settings.voice ? 'Aktif' : 'Nonaktif', settings.voice ? 'on' : 'off'),
            chip('Suara', genderLabel + ' · ' + engineLabel, ''),
            chip('Live chat', data.chatAvailable ? 'Terhubung' : 'Terputus', data.chatAvailable ? 'on' : 'off'),
            chip('Antrean pesan', String(data.queueLength || 0), ''),
            chip('Antrean suara', String((data.speaking || 0) + speech.queue.length), '')
        ].join('');
    }

    function renderQueues() {
        if (!els.status || !els.status.dataset.ready) {
            return;
        }
        const target = els.status.querySelectorAll('.sp-chip b');
        if (target.length >= 6) {
            target[5].textContent = String(speech.queue.length + (speech.playing ? 1 : 0));
        }
    }

    function syncControls(settings) {
        currentSettings = settings || {};
        if (els.enabled) els.enabled.checked = Boolean(currentSettings.enabled);
        if (els.random) els.random.checked = Boolean(currentSettings.random);
        if (els.rejoin) els.rejoin.checked = Boolean(currentSettings.onRejoin);
        if (els.antiDuplicate) els.antiDuplicate.checked = Boolean(currentSettings.antiDuplicate);
        if (els.chat) els.chat.checked = Boolean(currentSettings.chat);
        if (els.voice) els.voice.checked = Boolean(currentSettings.voice);
        if (els.joinSound) els.joinSound.checked = currentSettings.joinSound !== false;
        if (els.delay && document.activeElement !== els.delay) els.delay.value = currentSettings.delay || 0;
        if (els.maxQueue && document.activeElement !== els.maxQueue) els.maxQueue.value = currentSettings.maxQueue || 6;
        if (els.engine) els.engine.value = currentSettings.voiceEngine || 'browser';
        if (els.volume) els.volume.value = currentSettings.volume != null ? currentSettings.volume : 100;
        if (els.rate) els.rate.value = currentSettings.rate || 1;
        if (els.pitch) els.pitch.value = currentSettings.pitch != null ? currentSettings.pitch : 1;
        if (els.voiceName) els.voiceName.value = currentSettings.voiceName || '';
        if (els.gender) {
            Array.prototype.forEach.call(els.gender.querySelectorAll('button'), function (button) {
                button.classList.toggle('active', button.dataset.gender === (currentSettings.voiceGender || 'random'));
            });
        }
        if (els.volumeValue) els.volumeValue.textContent = (currentSettings.volume != null ? currentSettings.volume : 100) + '%';
        if (els.rateValue) els.rateValue.textContent = Number(currentSettings.rate || 1).toFixed(1) + 'x';
        if (els.pitchValue) els.pitchValue.textContent = Number(currentSettings.pitch != null ? currentSettings.pitch : 1).toFixed(1);
        renderVoiceOptions();
    }

    // Perangkat tanpa suara TTS (mis. OBS tanpa paket bahasa) otomatis memakai mesin server
    function maybeSwitchEngine(data) {
        if (engineAutoSwitched || voices.length > 0) {
            return;
        }
        if (Date.now() - startedAt < 1500) {
            return;
        }
        if (!data.settings || data.settings.voiceEngine !== 'browser') {
            return;
        }
        engineAutoSwitched = true;
        sendSettings({ voiceEngine: 'server' });
    }

    function handleState(data) {
        if (!data) {
            return;
        }
        backend = data.ttsBackend || backend;
        maybeSwitchEngine(data);
        syncControls(data.settings);
        renderStats(data);
        renderStatus(data);
        if (els.status) {
            els.status.dataset.ready = '1';
        }
        renderQueues();
    }

    function sendSettings(patch) {
        bridge.sendMessage({ type: 'welcome-set', settings: patch });
    }

    function wireEvents() {
        function onToggle(element, key) {
            if (!element) {
                return;
            }
            element.addEventListener('change', function () {
                const patch = {};
                patch[key] = element.checked;
                sendSettings(patch);
            });
        }

        onToggle(els.enabled, 'enabled');
        onToggle(els.random, 'random');
        onToggle(els.rejoin, 'onRejoin');
        onToggle(els.antiDuplicate, 'antiDuplicate');
        onToggle(els.chat, 'chat');
        onToggle(els.voice, 'voice');
        onToggle(els.joinSound, 'joinSound');

        if (els.delay) {
            els.delay.addEventListener('change', function () {
                const value = Math.round(clamp(els.delay.value, 0, 60, 0));
                els.delay.value = value;
                sendSettings({ delay: value });
            });
        }

        if (els.maxQueue) {
            els.maxQueue.addEventListener('change', function () {
                const value = Math.round(clamp(els.maxQueue.value, 1, 30, 6));
                els.maxQueue.value = value;
                sendSettings({ maxQueue: value });
            });
        }

        if (els.engine) {
            els.engine.addEventListener('change', function () {
                sendSettings({ voiceEngine: els.engine.value });
            });
        }

        if (els.gender) {
            els.gender.addEventListener('click', function (event) {
                const button = event.target.closest('button[data-gender]');
                if (!button) {
                    return;
                }
                sendSettings({ voiceGender: button.dataset.gender });
            });
        }

        if (els.voiceName) {
            els.voiceName.addEventListener('change', function () {
                sendSettings({ voiceName: els.voiceName.value });
            });
        }

        function onSlider(element, key, label, format) {
            if (!element) {
                return;
            }
            element.addEventListener('input', function () {
                if (label) {
                    label.textContent = format(element.value);
                }
            });
            element.addEventListener('change', function () {
                const patch = {};
                patch[key] = Number(element.value);
                sendSettings(patch);
            });
        }

        onSlider(els.volume, 'volume', els.volumeValue, function (value) {
            return Math.round(Number(value)) + '%';
        });
        onSlider(els.rate, 'rate', els.rateValue, function (value) {
            return Number(value).toFixed(1) + 'x';
        });
        onSlider(els.pitch, 'pitch', els.pitchValue, function (value) {
            return Number(value).toFixed(1);
        });

        if (els.preview) {
            els.preview.addEventListener('click', function () {
                bridge.sendMessage({ type: 'welcome-preview' });
            });
        }

        if (els.historyButton) {
            els.historyButton.addEventListener('click', function () {
                els.history.classList.toggle('show');
                if (els.history.classList.contains('show')) {
                    bridge.sendMessage({ type: 'welcome-get' });
                }
            });
        }

        if (els.reset) {
            els.reset.addEventListener('click', function () {
                if (window.confirm('Atur ulang daftar kalimat sambutan? Semua kalimat akan diacak dari awal.')) {
                    bridge.sendMessage({ type: 'welcome-reset' });
                }
            });
        }

        if (els.resetStats) {
            els.resetStats.addEventListener('click', function () {
                bridge.sendMessage({ type: 'welcome-reset-stats' });
            });
        }

        if (els.testMale) {
            els.testMale.addEventListener('click', function () {
                bridge.sendMessage({ type: 'welcome-test-voice', gender: 'male' });
            });
        }

        if (els.testFemale) {
            els.testFemale.addEventListener('click', function () {
                bridge.sendMessage({ type: 'welcome-test-voice', gender: 'female' });
            });
        }

        if (els.stop) {
            els.stop.addEventListener('click', function () {
                stopAll();
                bridge.sendMessage({ type: 'welcome-stop-voice' });
            });
        }
    }

    function cacheElements() {
        els.greetingLayer = byId('greetingLayer');
        els.enabled = byId('welcomeEnabled');
        els.random = byId('welcomeRandom');
        els.rejoin = byId('welcomeRejoin');
        els.antiDuplicate = byId('welcomeAntiDuplicate');
        els.chat = byId('welcomeChat');
        els.voice = byId('welcomeVoice');
        els.joinSound = byId('welcomeJoinSound');
        els.delay = byId('welcomeDelay');
        els.maxQueue = byId('welcomeMaxQueue');
        els.engine = byId('welcomeEngine');
        els.gender = byId('welcomeGender');
        els.voiceName = byId('welcomeVoiceName');
        els.voiceNote = byId('welcomeVoiceNote');
        els.volume = byId('welcomeVolume');
        els.volumeValue = byId('welcomeVolumeValue');
        els.rate = byId('welcomeRate');
        els.rateValue = byId('welcomeRateValue');
        els.pitch = byId('welcomePitch');
        els.pitchValue = byId('welcomePitchValue');
        els.preview = byId('welcomePreview');
        els.historyButton = byId('welcomeHistoryButton');
        els.history = byId('welcomeHistory');
        els.reset = byId('welcomeReset');
        els.resetStats = byId('welcomeResetStats');
        els.testMale = byId('welcomeTestMale');
        els.testFemale = byId('welcomeTestFemale');
        els.stop = byId('welcomeStop');
        els.stats = byId('welcomeStats');
        els.badge = byId('welcomeBadge');
        els.voiceBadge = byId('welcomeVoiceBadge');
        els.status = byId('welcomeStatus');
        els.note = byId('welcomeNote');
    }

    window.WelcomeUI = {
        bind: function (next) {
            bridge = next || bridge;
            cacheElements();
            wireEvents();
            refreshVoices();
            if ('speechSynthesis' in window) {
                window.speechSynthesis.onvoiceschanged = refreshVoices;
            }
            setTimeout(function () {
                maybeSwitchEngine({ settings: currentSettings });
            }, 2000);
        },
        handle: function (data) {
            switch (data.type) {
                case 'welcome-state':
                    handleState(data);
                    break;
                case 'greeting':
                    showGreeting(data.text);
                    break;
                case 'speak':
                    enqueue(data);
                    break;
                case 'stop-speak':
                    stopAll();
                    break;
                default:
                    break;
            }
        }
    };
})();
