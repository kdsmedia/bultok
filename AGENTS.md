# bultok — catatan proyek

Aplikasi konektor TikTok LIVE: server Node/Express + `ws`, overlay web di `public/index.html`.

## Menjalankan

```bash
npm install
npm run dev             # PORT=12000, URL pengembangan yang terdaftar di Firebase
node server.js          # default PORT=3000 bila PORT tidak diisi
```

Butuh Node >= 20. `node --check server.js` untuk cek sintaks cepat.

## Struktur

- `server.js` — Express + WebSocket. Menghubungkan `tiktok-live-connector` v2, memetakan event ke pesan WS, memutar suara lewat antrean.
- `lib/welcome.js` — mesin sambutan otomatis: shuffle bag 200 kalimat, anti duplikat per akun, antrean chat, TTS, statistik, simpan status di `data/welcome-state.json`.
- `lib/greetings.json` — 200 kalimat sapaan, tiap kalimat punya `{name}`.
- `lib/user-info.js` — pembaca data penonton (`nickname` sebagai nama tampilan, foto profil dari berbagai bentuk payload v1/v2/v3).
- `public/index.html` — seluruh UI overlay (CSS + JS inline): status, jumlah penonton, foto melayang (maksimal 12 sekaligus), foto besar berpigura, pengaturan.
- `public/welcome.js` — panel sambutan + mesin suara TTS di sisi overlay (SpeechSynthesis, antrean, volume/kecepatan/nada).
- `lib/config.js` — konfigurasi akun: direktori data, project Firebase, email admin, nama cookie sesi, zona waktu, seed paket.
- `lib/store.js` + `lib/db.js` — penyimpanan JSON per koleksi (users, sessions, packages, transactions, api-keys, admin-logs, settings, counters) dengan tulis atomik.
- `lib/auth.js` — verifikasi ID token Google/Firebase di server, sesi, kunci koneksi, middleware `requireAuth`/`requireAdmin`/`requireActiveSubscription`.
- `lib/subscription.js` — status paket, aturan aktivasi, kedaluwarsa transaksi.
- `lib/payments/qris-payload.js` — payload QRIS EMVCo: CRC-16, baca tag, sisipkan nominal.
- `lib/payments/qris.js` — mode lokal (payload merchant) dan mode penyedia (endpoint HTTP).
- `lib/api.js` — seluruh rute `/api/*` (auth, paket, transaksi, admin, webhook).
- `public/login.html` — halaman awal + tombol LOGIN DENGAN GOOGLE (Firebase Auth).
- `public/dashboard.html` — dashboard utama pengguna: status langganan, pilih paket, pembayaran QRIS, kunci OBS, dan riwayat pembelian.
- `public/admin.html` — Admin Panel (pengguna, paket, API key, pembelian/transaksi, log).
- `public/app/` — aset bersama halaman akun (`ui.css`, `client.js`).
- `public/icon/` — ikon aplikasi (1024/512/384/192/180/96/64/32 + `favicon.ico`), dibuat ulang `python3 scripts/make-icon.py`.
- `public/manifest.webmanifest` — manifest PWA (nama, tema, ikon).
- `payment-config.example.json` — contoh konfigurasi penyedia QRIS (tanpa kredensial asli).
- `public/frames/vip1..vip5.png` — bingkai gift transparan 512x512, dihasilkan `scripts/extract-frames.py` dari `1798551411048.jpg`.
- `public/sounds/` — efek suara (`anjay`, `hallo`, `kentut`, `winner`).

Aturan Firebase ada di `firebase/firestore.rules` dan `firebase/database.rules.json`: keduanya menolak semua akses klien karena aplikasi ini tidak memakai database cloud — data tetap di berkas JSON pada `data/` dan hanya disentuh server. Firebase Storage sengaja tidak dipakai (fitur berbayar), jadi `storageBucket` juga tidak dikirim ke browser. Terapkan aturannya dengan `npm run rules:deploy` (membutuhkan `FIREBASE_TOKEN` atau `firebase login`); `npm run rules:check` hanya memvalidasi berkas secara lokal lewat `scripts/test-rules.js`, yang juga gagal bila ada halaman klien memuat SDK Firestore/Realtime Database/Storage.

Panel admin wajib sinkron dengan API: setiap rute `/api/admin/*` harus dipakai panel dengan metode yang sama, dan panel harus membaca semua field yang dikirim server (rincian `statusCounts`, `packages`, `payments.mode/provider/missingFields`, `subscription.state/queued/pending`, `payment.expiresAt`, `subscription.startedAt/endsAt`, `history`, `packages.sort`, `key.length`). Penjaga otomatisnya `scripts/test-admin-sync.js` (`npm test`), yang juga gagal bila panel memakai status atau rute yang tidak ada di server. Transaksi berstatus `PEMBAYARAN_TERDETEKSI` tetap harus bisa difilter dari panel, dan konfirmasi mengirim `note` yang disimpan di `verification.note`.

Pengelolaan akun dari panel: daftar pengguna sengaja ringkas (avatar inisial, nama, email, status, tombol KELOLA) dan seluruh detail baru tampil di modal. Modal itu yang menangani blokir/aktifkan, edit `nameOverride` + `note` (nama tampilan tidak tertimpa saat pengguna login lagi), dan hapus akun. Hapus bersifat lunak: `deletedAt` diset, `active` jadi false, semua sesi pengguna diputus, kunci OBS dicabut, dan transaksi tetap tersimpan untuk pembukuan; akun terhapus hilang dari daftar, detailnya 404, dan login ditolak dengan `ACCOUNT_DELETED`. Akun administrator tidak bisa dinonaktifkan maupun dihapus (`ADMIN_PROTECTED`).

Panel admin tidak memakai `window.confirm`: dialog bawaan browser bisa diblokir di webview (Instagram/TikTok) sehingga tombol seperti HAPUS tampak tidak berfungsi. Semua konfirmasi memakai `askConfirm()` + `#confirmModal` di dalam halaman. Id elemen panel juga harus unik karena `$('id')` mengambil elemen pertama yang cocok; `test-admin-sync.js` menjaga kedua aturan itu.

## Protokol WebSocket

Klien → server: `{type:'connect', username}`, `{type:'sound-ended', soundId}`, `{type:'welcome-get'}`, `{type:'welcome-set', settings}`, `{type:'welcome-preview'}`, `{type:'welcome-reset'}`, `{type:'welcome-reset-stats'}`, `{type:'welcome-test-voice', gender}`, `{type:'welcome-stop-voice'}`, `{type:'speak-ended', id, ok}`.
Server → klien: `status` (idle/connecting/connected/error), `error`, `play-sound`, `stop-sound`, `floating-photo`, `big-photo`, `roomUser`, `welcome-state`, `greeting`, `speak`, `stop-speak`.

## Bingkai gift

`server.js` menghitung `diamondCount * repeatCount`, lalu `giftTier`:

| diamond | bingkai |
| --- | --- |
| < 10 | VIP 1 |
| 10–49 | VIP 2 |
| 50–199 | VIP 3 |
| 200–999 | VIP 4 |
| >= 1000 | VIP 5 |

## Tampilan halaman akun

`public/dashboard.html` adalah halaman utama pengguna: bilah status langganan (sisa masa aktif, mulai, berakhir, plus bilah progres), daftar paket berupa minicard sebaris tiga (medali 🥇🥈🥉, durasi, harga, tombol Pilih), blok game interaktif berisi enam minicard sebaris tiga dengan tinggi baris tetap 88px (daftarnya ada di konstanta `GAMES` di dalam halaman). Kartu pertama adalah thumbnail Bubble (`public/games/bubble-256.png` + `.webp`) yang memenuhi seluruh kartu tanpa teks dan menautkan ke aplikasi BULTOK di `/index.html`; kartu itu diredupkan dan tidak bisa diklik bila paket belum aktif, karena gerbang `BULTOK_GATE` di `index.html` menutup aplikasi untuk akun tanpa paket. Lima kartu lain masih beremoji dan hanya menampilkan pesan "segera hadir", kartu pembayaran QRIS, kunci koneksi OBS, lalu riwayat pembelian selebar halaman. Di layar sempit kolom bertumpuk, angka status menjadi baris label-nilai, dan riwayat berubah menjadi baris dua tingkat dengan lencana status pendek — semuanya lewat CSS, tanpa duplikasi markup.

Tautan Admin Panel di dashboard dirender dari `user.admin` yang dikirim server, jadi akun lain tidak pernah melihatnya sama sekali. Satu-satunya administrator adalah `appsidhanie@gmail.com` (`ADMIN_EMAILS` default hanya berisi alamat itu; tambah lewat env bila perlu). `/admin.html` juga dijaga di server: tamu dialihkan ke `/login.html`, akun non-admin ke `/dashboard.html`, dan setiap rute `/api/admin/*` menolak akun non-admin maupun akun yang dinonaktifkan.

Tata letak `public/admin.html` memakai `.admin-wrap` (maksimal 1240px) dengan grid tetap: ringkasan empat kartu (4 kolom di desktop, 2 di tablet, 2 di ponsel), menu tab selalu 5 kolom sama lebar dalam satu baris dengan label pendek (Transaksi, Pengguna, Paket, API key, Log) sehingga muat di semua lebar layar, dan tabel yang berubah menjadi kartu bertumpuk di bawah 980px lewat `data-label` pada setiap `<td>`. Tombol aksi di baris formulir memakai `.form-action`/`.key-actions` sehingga selebar isinya, dan tabel transaksi memakai `sid-table compact` agar barisnya ringkas.

Zoom dimatikan di halaman akun (`SID.lockZoom()` menahan Ctrl+roda, Ctrl +/−/0, dan gesture Safari; `touch-action: pan-x pan-y` di `ui.css` menahan pinch dan double-tap). Kalau suatu saat zoom perlu dibuka lagi, hapus pemanggilan `SID.lockZoom()` di halaman terkait.

## Lingkungan pengembangan

URL pengembangan yang dipakai sekarang: `https://work-1-hmpznboihrxhfsgq.prod-runtime.all-hands.dev` (port 12000). Domain itu sudah didaftarkan di Firebase Console sebagai authorized domain, jadi login Google bisa diuji langsung di sana. Jalankan aplikasi dengan `npm run dev` agar port-nya cocok; jangan ganti domain tanpa menambahkannya dulu di Firebase (kalau tidak, popup login gagal `auth/unauthorized-domain`).

Data pengembangan tersimpan di `data/` pada mesin ini (diabaikan git). Uji otomatis tetap memakai direktori sementara, jadi tidak mengotori data pengembangan.

## Ikon dan splashscreen

Ikon aplikasi dibuat oleh `scripts/make-icon.py` (Pillow): rounded-square bergradasi laut malam, huruf B tebal, titik LIVE merah. Skrip menghasilkan `public/icon/icon-*.png` dan `favicon.ico`; jalankan ulang skrip setiap kali resep diubah. Halaman `login.html` memakai ikon itu untuk splashscreen (animasi CSS yang memudar sendiri, jadi tetap hilang walau JavaScript gagal), dan semua halaman memasang favicon, `apple-touch-icon`, serta `manifest.webmanifest`.

## Login Google, paket langganan, dan Admin Panel

Alur wajib: buka `/` -> login Google -> cek paket -> pilih paket -> bayar QRIS -> admin konfirmasi -> paket aktif.

1. `public/login.html` melakukan login Google lewat Firebase Auth, lalu mengirim **ID token** ke `POST /api/auth/google`.
2. Server memverifikasi sendiri tanda tangan RS256 token dengan JWKS resmi Google (`lib/auth.js`), bukan mempercayai email dari klien. Issuer harus `https://securetoken.google.com/<projectId>`, audiens `<projectId>`, `exp` belum lewat. Identitas akun diambil dari klaim `sub`/`user_id`, jadi satu akun Google selalu menjadi satu akun BULTOK.
3. Sesi disimpan sebagai cookie `bultok_session` (HttpOnly, SameSite=Lax) dan juga dikembalikan di body. Identitas bisa juga dibawa lewat `Authorization: Bearer <sesi|kunci>` atau `X-Api-Key`.
4. `GET /api/auth/me` mengembalikan pengguna, status paket, dan role admin.

### Pemeriksaan akses (di backend, bukan di tampilan)

- Pesan WebSocket `connect`, `welcome-set`, `welcome-preview`, `welcome-test-voice`, dan `welcome-reset` hanya dijalankan bila kredensial sah **dan** paket aktif. Bila tidak, server mengirim `{type:'access-denied', code:'AUTH_REQUIRED'|'SUBSCRIPTION_REQUIRED', subscription}` dan tidak menyambung ke TikTok.
- Overlay menampilkan gerbang `#accessGate` (z-index 9000) dan memeriksa ulang `/api/auth/me` tiap 60 detik, jadi paket yang kedaluwarsa langsung mengunci overlay.
- Kunci OBS ikut dikirim di **semua** pesan WebSocket (bukan hanya `connect`) dan ikut di pemeriksaan berkala `/api/auth/me?key=...`. Tanpa itu, `welcome-set`/`welcome-preview` sebelum `connect` ditolak `AUTH_REQUIRED` dan gerbang overlay terkunci padahal paket aktif.
- Status tidak pernah disimpan sebagai kolom "aktif" yang bisa diubah klien: `lib/subscription.js` menghitungnya dari transaksi berstatus `BERHASIL` pada waktu server.

### OBS tanpa login Google

OBS Browser Source tidak bisa membuka popup Google. Pengguna membuat **kunci koneksi** di `/dashboard.html` (atau admin membuatnya di panel), lalu memasang overlay dengan `/?key=blt_...`; halaman menyimpan kunci itu di `localStorage['bultok:key']` dan mengirimnya di setiap pesan WebSocket. Kunci disimpan sebagai hash SHA-256 (hanya prefiks yang ditampilkan) dan bisa dicabut kapan saja.

### Paket dan pembelian

- Paket awal ditanam sekali oleh `seedPackages()`: 7 hari Rp25.000, 15 hari Rp6.000, 30 hari Rp90.000. Harga 15 hari memang Rp6.000 sesuai ketentuan, bukan salah ketik.
- Halaman pembelian selalu membaca `GET /api/packages` (database). Paket dengan `active: false` tidak ditawarkan dan `POST /api/transactions` menolaknya (`PACKAGE_INACTIVE`).
- `POST /api/transactions` mengambil harga, durasi, dan nama paket dari database; nilai `price`/`amount`/`status` dari klien diabaikan. ID transaksi berurutan unik `BLT-TRX-<tahun>-<6 digit>`.
- Transaksi menyimpan salinan identitas pembeli, paket, nominal, data pembayaran (referensi penyedia, QR, batas waktu), hasil verifikasi admin, dan riwayat status.

### QRIS dinamis

Dua mode, dipilih otomatis:

- **Mode lokal (`local`, default).** Payload QRIS statis milik merchant (`config.QRIS_PAYLOAD`, bisa diganti lewat env `QRIS_PAYLOAD` atau `data/payment-config.json`) diubah menjadi QRIS dinamis di server: tag 54 (nominal) disisipkan pada urutan tag yang benar, tag 6304 dipertahankan, lalu CRC-16/CCITT-FALSE dihitung ulang. Nominal berasal dari harga paket di database, jadi browser tidak bisa mengubah jumlah tagihan. Gambar QR dibuat endpoint `GET /api/transactions/:id/qris.png` (hanya pemilik transaksi atau admin) dan sudah diuji bisa dipindai.
- **Mode penyedia (`http`).** Dipakai bila `provider`, `apiKey`, dan `createEndpoint` diisi: `createCharge()` meminta QRIS ke penyedia dan `verifyWebhook()` memeriksa HMAC-SHA256 body mentah.

Berkas konfigurasi: `data/payment-config.json` (salin dari `payment-config.example.json`) atau env `QRIS_MODE`, `QRIS_PAYLOAD`, `QRIS_PROVIDER`, `QRIS_MERCHANT_ID`, `QRIS_API_KEY`, `QRIS_CREATE_ENDPOINT`, `QRIS_STATUS_ENDPOINT`, `QRIS_WEBHOOK_SECRET`. Folder `data/` diabaikan git, jadi kredensial tidak ikut ter-commit. Batas waktu pembayaran diatur `PAYMENT_WINDOW_MINUTES` (default 15 menit) dan dihitung mundur di halaman pembayaran.

Webhook `POST /api/payments/webhook` menolak semua callback bila rahasia webhook belum diisi, memeriksa nominal terhadap harga transaksi, dan **hanya** menandai `MENUNGGU_KONFIRMASI`; aktivasi tetap menunggu admin.

### Aktivasi paket

- Masa aktif dihitung dari **waktu admin mengonfirmasi**, bukan saat membeli: `activationWindow(userId, days)`.
- Bila pengguna masih punya paket aktif (atau antrean), paket baru mulai tepat saat paket terakhir berakhir, sehingga sisa masa aktif tidak hilang dan dua paket tidak pernah aktif bersamaan.
- Status transaksi: `MENUNGGU_PEMBAYARAN`, `PEMBAYARAN_TERDETEKSI`, `MENUNGGU_KONFIRMASI`, `BERHASIL`, `DITOLAK`, `KEDALUWARSA`, `DIBATALKAN`. Transaksi yang lewat batas bayar ditandai `KEDALUWARSA` otomatis oleh `sweepExpired()`.
- Konfirmasi/tolak dijaga kunci per transaksi (`transactionLocks`), jadi klik ganda tidak memproses dua kali; konfirmasi ulang ditolak `ALREADY_CONFIRMED`.

### Admin Panel

`public/admin.html` (hanya untuk akun administrator pada `ADMIN_EMAILS`, default `appsidhanie@gmail.com`) berisi lima blok: manajemen pembelian & transaksi, daftar pengguna, daftar paket, pengelolaan API key, dan log aktivitas. Login dengan email admin langsung diarahkan ke panel ini (`public/login.html` memakai `landingFor`), sedangkan pengguna biasa ke dashboard.

- **Kunci API sistem.** Satu kunci untuk layanan eksternal, dikelola di blok Pengelolaan API key: `POST/PATCH/DELETE /api/admin/system-key` dengan validasi 16–200 karakter tanpa spasi. Nilainya disimpan di `data/settings.json` (folder `data/` di-ignore git) dan **tidak pernah** dikirim balik ke browser atau ditulis ke log — respons hanya berisi `masked` (prefiks + sufiks) dan status hasil pemeriksaan nyata: `BELUM_ADA`, `TERSIMPAN`, `AKTIF`, `TIDAK_VALID`, `TERJADI_KESALAHAN`.
- **Daftar pengguna.** Kolom nama, email, ID, tanggal daftar, status akun, paket, masa aktif, plus tombol KELOLA PENGGUNA. `GET /api/admin/users/:id` mengembalikan detail + riwayat transaksi; `PATCH /api/admin/users/:id` mengaktifkan/menonaktifkan akun (akun admin dilindungi, `409 ADMIN_PROTECTED`); `POST /api/admin/users/:id/package` menetapkan paket lewat transaksi `BERHASIL` bermetode `ADMIN` supaya masa aktif tetap dihitung `activationWindow`. Akun nonaktif ditolak di `/api/auth/google`, `/api/auth/me`, dan semua rute yang butuh login (`403 ACCOUNT_DISABLED`).
- **Daftar paket.** Tiap paket tampil sebagai kartu dengan nama, durasi, harga, status ON/NONAKTIF, tombol EDIT (modal nama/durasi/harga + SIMPAN/BATAL, validasi di klien dan server) dan tombol ON/OFF. Menonaktifkan paket hanya menutup penjualan baru (`POST /api/transactions` menjawab `409 PACKAGE_INACTIVE`) dan tidak menyentuh `subscription` pengguna yang sudah aktif.

Semua rute `/api/admin/*` memakai `requireAdmin`; percobaan akses non-admin dicatat sebagai `AKSES_ADMIN_DITOLAK`. Setiap konfirmasi, penolakan, perubahan paket, aktivasi/nonaktivasi akun, penetapan paket pengguna, dan pengelolaan kunci masuk `data/admin-logs.json` (nilai kunci tidak pernah dicatat).

### Langkah di luar kode (wajib sekali)

1. Firebase Console project `bultok-dbec2` -> Authentication -> aktifkan provider **Google**.
2. Tambahkan domain aplikasi ke Authentication -> Settings -> **Authorized domains** (localhost dan domain produksi), kalau tidak, popup login gagal `auth/unauthorized-domain`.
3. Isi `data/payment-config.json` setelah penyedia QRIS resmi ditunjuk.

### Arak-arakan foto hadiah (satu pengirim = satu induk)

Tiap hadiah final menambah satu foto induk berbingkai (`createDancer`), bukan menimpa foto sebelumnya. Induk disimpan di array `parade` (maksimal `PARADE_MAX` = 5); kalau penuh, induk terlama keluar lebih dulu. Semua gerak dijalankan satu loop rAF (`startParade` -> `stepParade`).

- **Sendirian** (`parade.length === 1`): berkeliling mengikuti elips `orbitOffset`, radius tumbuh dari 0 selama `ORBIT_RAMP_MS`, satu putaran `ORBIT_PERIOD_MS` (20 detik).
- **Ramai** (2 induk atau lebih): posisi dari `formationAt`, bentuknya berganti tiap `FORMATION_MS` (9 detik) dan diblender `FORMATION_BLEND_MS` supaya tidak melompat. Bentuk di `FORMATIONS`: `spiral`, `fireworks`, `vortex`, `wave`, `star`. `separatePoints` menjaga jarak minimal `PARADE_GAP` x lebar bingkai.
- **Halus**: posisi dikejar dengan pelandaian `FORMATION_GLIDE_MS` (220 ms).
- **Boleh lewat tepi layar**: tidak ada `clampToScreen`; pusat orbit memakai `ORBIT_OVERSCAN` (0,94) sehingga bingkai menyembul keluar layar lalu masuk lagi.

Ukuran: induk selalu `--big-photo-size: min(78vmin, 620px)`; foto anak `calc(min(78vmin, 620px) / 2)` (tepat separuh) lewat kelas `.big-photo-child`. Anak memakai `buildDancerElement()` + `applyDancerLook()` yang sama, jadi bingkai, warna, dan detailnya identik dengan induk. Bingkai (`.big-photo-frame`, z-index 2) selalu di depan foto (`.big-photo-avatar`, z-index 1) dan foto memakai ukuran lubang `--hole-w`/`--hole-h` dari `FRAME_LAYOUT`.

Foto anak lahir satu per satu tiap `CHICK_INTERVAL_MS` (240 ms) sebanyak `chickTargetFor`: 8 saat sendirian, lalu dibagi rata (maksimal `CHICK_TOTAL_MAX` = 16). Posisinya `childOrbitPoint`: tiap anak punya jari-jari, kecepatan putar, dan fase sendiri (0,7-1,0 x ukuran induk) sehingga sebarannya seperti kembang api yang mengelilingi induk.

Fase akhir (`BURST_MS` = 3,6 detik terakhir): `burstProgress` naik 0..1, `burstSpread` mekarkan barisan keluar, `childFade` memudarkan anak satu per satu dari yang paling belakang, lalu induk dan anaknya dihapus (`removeDancer`).

Foto hanya ditampilkan setelah gambarnya benar-benar siap (`load`), sebelum itu yang tampil huruf awal nama, jadi lubang bingkai tidak pernah tampak hitam atau kosong saat gambar masih dimuat.

Pratinjau: `?demo=5` bingkai diam di tengah, `?demo=5&gerak=1` gerakan penuh, `?parade=4` empat pengirim sekaligus.

### Volume keluaran suara

Panel pengaturan punya dua pengatur volume: **Volume keluaran** (`#outputVolume`) untuk semua suara, dan **Volume suara TTS** (`#welcomeVolume`) khusus suara sambutan.

- `applyOutputVolume` menyimpan nilai ke `localStorage['bultok:output-volume']`, mengatur `audio.volume` (bunyi halo mp3 dan bunyi hadiah dari server), lalu menyalin UI slider dan label persen.
- `window.BultokVolume.get()` membagikan faktor 0..1 ke `public/welcome.js`; di sana `speakNow` mengalikan volume TTS (`voice.volume`) dengan faktor itu, baik untuk mesin Browser (`SpeechSynthesisUtterance.volume`) maupun Server (`<audio>.volume`).
- `clampVolume` menganggap `null`/`''` (localStorage kosong) sebagai default 100%, bukan 0.

### Tarik ke bawah untuk memuat ulang

Halaman punya pull-to-refresh sendiri (bukan scroll bawaan): `pointerdown` di area kosong mencatat titik awal, `pointermove` ke bawah lebih dari 14 px menampilkan `#pullRefresh`, dan `pointerup` melewati `PULL_TRIGGER` (96 px) memutar spinner lalu `window.location.reload()`. Gestur diabaikan kalau dimulai dari `button, input, select, textarea, a` supaya tidak bentrok dengan tombol pengaturan atau interaksi lain.

Foto besar hanya dikirim saat hadiah dianggap final: `repeatEnd` bernilai benar, hadiah `streakable === false`, atau tidak ada kabar lanjutan selama `GIFT_SETTLE_MS` (2,5 detik). Timer cadangan ini perlu karena TikTok sering tidak mengirim `repeatEnd`, dan tanpa timer foto pengirim tidak pernah muncul. Rangkaian hadiah yang sama hanya menghasilkan satu foto karena timer lama dibatalkan setiap kali hadiah berikutnya datang.

`big-photo` membawa `giftTier`; klien memasang `public/frames/vipN.png` di atas avatar.

Letak foto diatur tabel `FRAME_LAYOUT` di `public/index.html`: tiap tingkat punya `w`, `h` (lebar/tinggi elips foto dalam persen kotak bingkai) dan `x`, `y` (titik pusatnya). `applyDancerLook` menyalinnya ke `--hole-w`/`--hole-h`/`--hole-x`/`--hole-y`, dan `.big-photo-avatar` memakai `top`/`left` dari `--hole-x`/`--hole-y` dengan `translate(-50%, -50%)`.

Aturan presisi: foto **di belakang** bingkai (z-index 1 vs 2) dan ukurannya dibuat lebih besar dari lubang supaya tepinya menyelip di bawah logam — tidak boleh ada piksel lubang yang tidak tertutup foto (latar tembus), dan foto juga tidak boleh menyembul ke area transparan bingkai. Nilai tabel dihitung dengan:

    python3 scripts/fit-frames.py      # cetak tabel paling pas
    python3 scripts/check-frame-fit.py # verifikasi: gap dan sembul harus 0 px

`check-frame-fit.py` dipanggil juga oleh `scripts/test-floating.js`, jadi geometri bingkai ikut dijaga tes (dilewati kalau python3/numpy/Pillow tidak ada).

Bingkai dibuat ulang dari `1798551411048.jpg` dengan `python3 scripts/extract-frames.py` (butuh numpy + Pillow). Skrip itu: mengukur latar dari pinggir foto, membuat alpha halus dari jarak ke warna latar (`MATTE_LO`/`MATTE_HI`), membuang bayangan jatuh di sekitar bingkai (`BODY_DISTANCE` + `HALO_RADIUS`), menyimpan hanya komponen besar (`MIN_BLOB_AREA`, supaya kilau desain tetap ada tapi bercak kecil hilang), membuang sisa cincin yang benar-benar terlepas di area bawah pita (`UNDER_RIBBON_TOP`/`UNDER_RIBBON_HALF`), menutup lubang kecil di dalam logam, memaksa lubang wajah jadi elips transparan bersih, lalu membersihkan warna tepi dari warna latar. Sesudah itu jalankan `python3 scripts/measure-frames.py` (tanpa dependensi) untuk mencetak tabel `FRAME_LAYOUT` final: skrip memancarkan sinar dari tengah sampai menyentuh logam lalu mencocokkan elips. Naikkan `FRAME_VERSION` setiap bingkai diganti agar OBS tidak memakai gambar lama dari cache.

Aturan bawah pita: tidak boleh ada objek melayang di area tengah bawah bingkai (mulai 70% tinggi, selebar ±22% dari tengah). Sisa cincin yang terpotong pita dan terlepas dengan celah kosong selalu dibuang, berapa pun ukurannya, sehingga pita menutupi cincin dengan rapi. Komponen yang masih menempel pada logam/ornamen (mis. kilau VIP 5, sayap VIP 2) tetap dipertahankan. Dijaga `scripts/test-frames.js`.

Lubang tiap tingkat berbeda bentuk: VIP 1-3 hampir bulat (49,3% x 47,3%), VIP 4-5 lebih lebar (50,7% x 46,2% dan 50,2% x 46,5%), jadi jangan pakai satu angka untuk semua. Sisa lubang yang tidak tertutup foto (0,7-1,7%) hanya bagian transparan di samping banner, bukan cacat pemasangan: foto tidak boleh menutup area itu karena berada di luar cincin.

URL bingkai memakai `?v=FRAME_VERSION` (di `index.html`). Naikkan angka itu setiap kali berkas `public/frames/*.png` diganti, karena OBS Browser Source menyimpan gambar lama di cache dan akan terus menampilkan bingkai versi lama.

## Sambutan otomatis (auto welcome greeting)

Alur: `memberJoin` → `welcome.greet(user)` → ambil nama tampilan → ambil kalimat dari shuffle bag → kirim chat (bila `chat` aktif) → `speak` ke klien (bila `voice` aktif) → catat riwayat.

- Nama yang dipanggil **wajib** `nickname` (nama tampilan). `uniqueId` hanya untuk identitas internal, tidak pernah diucapkan.
- Shuffle bag: 200 kalimat diacak, dipakai satu per satu tanpa pengulangan, lalu diacak ulang. `antiDuplicate` mencegah satu akun menerima kalimat yang sama dalam satu sesi.
- Antrean: `greet()` hanya menaruh pekerjaan di antrean (`maxQueue`, default 6, maksimal 30); pemrosesan serial dengan `chatGapMs` (1200 ms) agar chat tidak dianggap spam. `delay` hanya berlaku untuk sambutan pertama saat antrean kosong.
- Deduplikasi event ganda: `duplicateWindowMs` (4000 ms) per identitas akun.
- TTS dua mesin: `browser` (SpeechSynthesis, mendukung pria/wanita, volume, kecepatan, nada) dan `server` (Google Translate TTS → `data/tts/<sha1>.mp3`, disajikan di `/tts/`). Klien otomatis pindah ke mesin `server` bila perangkat tidak punya suara TTS.
- Gender suara mesin `browser`: memilih voice pria/wanita asli; bila perangkat hanya punya satu jenis suara, `pitch` diturunkan (`×0,7`) untuk pria atau dinaikkan (`×1,25`) untuk wanita.
- Gender suara mesin `server` (`lib/tts.js`) memakai rantai penyedia `edge → drat → google`; urutannya bisa dipaksa lewat env `TTS_PROVIDER=edge|drat|google`.
  - `edge` — Microsoft Edge TTS lewat paket `@andresaya/edge-tts` (port Node dari rany2/edge-tts). Suara `id-ID-ArdiNeural` (pria) dan `id-ID-GadisNeural` (wanita), plus `rate`/`pitch` dari pengaturan. Butuh internet.
  - `drat` — TTS-Indonesia-Gratis (`pip install TTS-Indonesia-Gratis`, perintah `tts_drat`) dengan pembicara Wibowo/Ardi (pria) dan Gadis (wanita). Offline, model ±330 MB diunduh sekali. Deteksi otomatis lewat `TTS_DRAT_CMD` atau `~/env/bin/tts_drat`.
  - `google` — `translate.google.com/translate_tts`, satu suara wanita, cadangan terakhir. Karena tidak punya pilihan gender, klien memakai `playbackRate 0,8` + `preservesPitch = false` agar terdengar pria.
- Gangguan sambung ulang sengaja **tidak** memunculkan blok teks `#status`: LED merah berkedip sudah menandainya, dan teks di overlay dianggap mengganggu tampilan. Blok teks hanya muncul bila pesan server menyebut layanan tanda tangan (perlu tindakan), atau untuk keadaan `ended`/`error`.
- Header popup pengaturan memuat indikator `#liveIndicator`: hanya dua LED tanpa teks. LED hijau (`#ledLive`) menyala saat `status.state === 'connected'`, LED merah (`#ledDown`) menyala untuk semua keadaan lain (idle/connecting/reconnecting/error/ended) dan berkedip saat sedang menyambung. Keterangan lengkap ada di atribut `title`.
- Sambung ulang otomatis di `server.js`: `desiredUsername` bertahan setelah putus, `scheduleReconnect()` memakai backoff 3s→60s (maks 30 percobaan), status `reconnecting` disiarkan ke klien. `streamEnd` dan disconnect manual memanggil `disconnectLive({ forget: true })` sehingga tidak ada percobaan ulang.
- Foto melayang (`showFloatingPhoto` → `startFloating`): posisi awal acak di seluruh layar, lalu tiap tujuan berikutnya dipilih lewat `pickNextPhotoPoint` (minimal ~35% diagonal layar agar benar-benar berpindah). Satu transisi CSS per tujuan, durasinya `jarak × 11ms` dibatasi 2,6–8 detik, easing `cubic-bezier(0.37, 0, 0.63, 1)`, lalu jeda 120ms sebelum tujuan berikutnya. Jangan mengubah target saat transisi berjalan — itu yang dulu membuat gerakan patah-patah.
- Latar overlay ada di lapisan `#bgLayer` (`position: fixed; inset: 0; z-index: 0`) — bukan `background-image` di `body` — supaya tetap menutup penuh saat layar penuh dan saat `100vh` berubah.
- Overlay punya dua tombol samar di kanan bawah: `#fullscreenButton` (layar penuh, hotkey `F`, ikon SVG berganti saat aktif) dan `#settingsButton` (⚙). Layar penuh memakai `requestFullscreen` dengan fallback `webkitRequestFullscreen`; di OBS Browser Source tombol ini tidak berefek karena tidak ada jendela.
- `joinSound` (bawaan `true`) mengatur bunyi `hallo.mp3` saat penonton masuk. `handleMemberJoin` memutar mp3 hanya bila `joinSound` aktif **dan** tidak ada suara sambutan TTS, supaya tidak bertumpuk. Sebelumnya `greet()` tidak pernah mengembalikan flag `voice`, jadi mp3 selalu diputar.
- Berkas suara disimpan di `data/tts/<sha1(gender|rate|pitch|teks)>.mp3` (edge), `-d.wav` (drat), `-g.mp3` (google); maksimal 400 berkas, yang lama dipangkas otomatis.
- Payload `speak` menyertakan `voice.natural`: `true` bila suara sudah pria/wanita asli (edge/drat) sehingga klien hanya memakai `playbackRate = rate`; `false` bila dari Google TTS sehingga klien menyesuaikan nada sendiri.
- Suara tidak pernah masuk ke siaran dengan sendirinya: overlay harus ditangkap OBS dengan audio aktif (Browser Source → Control audio via OBS).
- Statistik (`messagesSent`, `chatFailed`, `audioOk`, `audioFailed`, `ttsFail`, `rejoins`, `dropped`) dihitung di server; klien melaporkan hasil pemutaran lewat `speak-ended`.

## Popup setelan

Markup memakai kelas `.sp-*` (header, badge, field, switch, tombol) dengan tema gelap 3D: panel kaca, cincin gradien, kolom input inset, saklar 3D, tombol bertekan. Id yang dipakai JS tidak boleh diganti: `settingsPopup`, `overlay`, `settingsButton`, `usernameInput`, `usernameField`, `usernameError`, `backgroundSelect`, `enableBackground`, `connectButton`, `closeButton`, `closeButtonTop`.

Berkas `IMG_*.png` di root adalah berkas pribadi pengguna: sudah masuk `.gitignore`, jangan di-commit, jangan disalin ke `public/`, jangan diunggah.

## Aturan tampilan yang tidak boleh diubah

- Tombol ⚙ kanan bawah harus tetap **polos**: tanpa background, border, bayangan, atau kotak kaca. Ukurannya kecil dan warnanya sengaja samar (`rgba(255,255,255,.3)`) supaya tidak mencolok di layar. Jangan "memperindah" tombol ini.
- Blok `#status` tidak menampilkan info koneksi (`connecting`/`connected`). Hanya pesan error yang muncul, maksimal 8 detik, lalu hilang sendiri. Pesan "klik untuk mengaktifkan suara" tetap tampil sampai pengguna mengklik.

## Titik henti responsif

- `max-width: 420px` — popup setelan jadi selebar layar minus 28px, padding dirapatkan.
- `max-height: 620px` — layar pendek (HP mendatar): popup dibatasi `calc(100% - 24px)` dan `.sp-actions` dibuat `sticky` di bawah, jadi tombol Hubungkan/Tutup selalu terlihat tanpa perlu menggulir.
- `max-width: 380px` — judul/tab/input diperkecil agar tidak berdesakan.
- Sudah diuji pada 360×640, 390×844, 640×360, 768×1024, 1366×768, dan 1920×1080 (popup terbuka maupun tertutup). Cara cepat memeriksa: buka `index.html` di dalam `<iframe>` dengan ukuran tetap — media query mengikuti ukuran iframe, bukan jendela browser.
- Elemen HUD tidak bertumpuk di layar kecil: `#viewers` `bottom: 84px` di atas tombol ⛶ (`right: 78px; bottom: 20px`) dan ⚙ (`right: 20px; bottom: 20px`).

## Lapisan z-index

Konten (foto melayang 1000, foto besar 2000) selalu di bawah kontrol UI (tombol setelan 3000, overlay 3001, popup 3002). Jangan menaikkan z-index konten melebihi UI, popup setelan akan tertutup.

## Ketahanan koneksi TikTok

Tiga hal membuat sambungan sering terputus lalu menyambung ulang terus:

1. `tiktok-live-connector` 2.x memutus socket yang hening 35 detik (`DEFAULT_WS_INACTIVITY_TIMEOUT`). Live yang sepi jadi terputus sendiri. `server.js` menaikkannya ke 180 detik lewat `wsConfigOverrides`, dengan denyut tetap 10 detik.
2. Sambung ulang dulu membuat instance `TikTokLiveConnection` baru setiap kali, jadi cookie, perangkat, dan sesi TikTok hilang dan permintaan tanda tangan menumpuk. Sekarang instance yang sama dipakai ulang (`liveConnectionFor`), dan instance baru hanya dibuat saat streamer berganti atau gagal tiga kali berurutan.
3. Koneksi TikTok dulu diputus begitu dasbor terakhir menutup socket, sehingga reload halaman atau HP yang terkunci memaksa sambungan baru dari nol. Sekarang ada tenggang 5 menit (`CLIENT_GRACE_MS`) sebelum dilepas.

Sambung ulang tidak pernah menyerah: jeda 1 detik lalu berlipat sampai maksimal 15 detik, dengan sedikit acak agar tidak menabrak TikTok bersamaan. Status tetap `reconnecting` (LED merah berkedip) dan nomor percobaan ikut dikirim. `connect()` dibatasi 30 detik supaya percobaan yang menggantung tidak menahan status selamanya, dan semua pembukaan sambungan diserialkan (`openTask`) agar dua tab yang menekan Hubungkan bersamaan tidak membuka dua socket (TikTok memutus yang lama).

Layanan tanda tangan Euler Stream membatasi permintaan bila tidak memakai kunci API; tanpa kunci, sambungan gagal berulang kali dengan `SignatureRateLimitError`. Bila itu terjadi, jeda sambung ulang dinaikkan ke 60 detik (atau mengikuti header `retry-after`) dan panel menampilkan pesan agar kunci dipasang. Setel `TIKTOK_SIGN_API_KEY` (kunci gratis dari eulerstream.com) untuk kuota yang lebih longgar.

`GET /health` menampilkan `live`, `target`, `liveState`, `reconnectAttempts`, dan `signRateLimited` untuk mendiagnosa tanpa membuka log.

## Uji

- `npm test` → `scripts/test-welcome.js` (24 kasus), `scripts/test-user-info.js` (8 kasus), `scripts/test-tts.js` (16 kasus), `scripts/test-floating.js` (9 kasus), `scripts/test-gift.js` (3 kasus).
- `scripts/test-audio.js` menguji volume keluaran: pembulatan 0-100, faktor volume, slider di panel, penerapan ke suara server dan TTS, penyimpanan di localStorage, dan pembagian ke `welcome.js`.
- `scripts/test-floating.js` juga menguji mesin arak-arakan: slot tiap pemain tidak menumpuk (`formationPoint`), pergantian bentuk diblender (`formationAt`), pendorong jarak (`separatePoints`), pembagian foto anak (`chickTargetFor`), orbit anak (`childOrbitPoint`), fase pecah (`burstProgress`/`burstSpread`/`childFade`), ukuran anak separuh induk, urutan lapisan bingkai di atas foto, gerakan yang boleh lewat tepi layar, dan pull-to-refresh.
- `scripts/test-frames.js` membaca PNG bingkai tanpa dependensi (dekoder PNG + flood fill sendiri): ukuran 512x512 RGBA, tidak ada objek terlepas di area tengah bawah pita, objek utama menutupi kanvas, dan `FRAME_VERSION` di `index.html` sudah dinaikkan.
- `scripts/test-auth.js` menguji login Google (tanda tangan, audiens, kedaluwarsa, identitas dari token), sesi, kunci koneksi, logout, dan penjagaan admin. Token dibuat dengan kunci RSA lokal lewat `scripts/helpers/session.js` (jalur verifikasi yang sama dengan produksi).
- `scripts/test-payments.js` menguji harga tiga paket, penolakan fitur tanpa paket, ID transaksi unik, harga dari database, transaksi masuk admin panel, konfirmasi/penolakan, aktivasi dari waktu konfirmasi, antrean paket, kedaluwarsa otomatis, webhook bertanda tangan, dan log.
- `scripts/test-qris.js` menguji CRC payload merchant asli, penyisipan nominal, urutan tag, penolakan payload yang diubah, serta endpoint gambar QR (pemilik vs orang lain).
- `scripts/test-admin.js` menguji ringkasan admin, gerbang `/admin.html` (tamu, pengguna biasa, admin), daftar & detail pengguna, aktif/nonaktif akun (termasuk akun admin yang dilindungi dan penolakan login), penetapan paket oleh admin, kelola paket (edit nama/durasi/harga, ON/OFF, langganan lama tetap berjalan), kunci API sistem (tambah/ubah/hapus, nilai tidak pernah dikirim balik atau masuk log), filter/pencarian transaksi, dan log.
- `scripts/test-reconnect.js` menguji ketahanan koneksi: batas hening connector dinaikkan, putus sebentar pulih dengan instance yang sama, sambung ulang tetap jalan sampai percobaan ke-31 dan seterusnya (tidak menyerah), `connect()` yang menggantung dibatalkan lalu dicoba lagi, batas layanan tanda tangan dihormati dengan jeda panjang, dua dasbor tidak membuka dua socket, dan koneksi TikTok tidak diputus saat dasbor ditutup sebentar (baru dilepas setelah tenggang).
- `scripts/test-gift.js` menjalankan `server.js` sungguhan di port 45871 dengan konektor TikTok palsu (`require.cache`), lalu memeriksa pesan `big-photo`, `giftTier`, dan timer cadangan hadiah.
- Uji tampilan tanpa live: `?demo=1..5` menampilkan foto besar + bingkai, `?demo=0` menampilkan avatar huruf (tanpa foto).

- `curl localhost:PORT/health` → `{status:'ok', live, target, liveState, reconnectAttempts, signRateLimited, clients, sounds}`; rute tak dikenal → 404.
- Alur WS bisa diuji dengan `ws` dari Node: kirim `connect`, amati `status` idle → connecting → error bila akun tidak live.
- Untuk menguji gift tanpa live sungguhan, jalankan `server.js` dengan konektor palsu: ganti isi `require.cache` untuk `tiktok-live-connector` dengan kelas `EventEmitter` yang `connect()`-nya resolve, lalu `emit('gift', {user, gift:{name,diamondCount}, repeatCount, repeatEnd:1})`.
