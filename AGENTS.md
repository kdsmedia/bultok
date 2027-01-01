# bultok — catatan proyek

Aplikasi konektor TikTok LIVE: server Node/Express + `ws`, overlay web di `public/index.html`.

## Menjalankan

```bash
npm install
node server.js          # default PORT=3000; PORT=12000 dipakai saat uji lokal
```

Butuh Node >= 20. `node --check server.js` untuk cek sintaks cepat.

## Struktur

- `server.js` — Express + WebSocket. Menghubungkan `tiktok-live-connector` v2, memetakan event ke pesan WS, memutar suara lewat antrean.
- `public/index.html` — seluruh UI overlay (CSS + JS inline): status, jumlah penonton, foto melayang (maksimal 12 sekaligus), foto besar berpigura, pengaturan.
- `public/frames/vip1..vip5.png` — bingkai gift transparan 512x512, dihasilkan `scripts/extract-frames.py` dari `1798551411048.jpg`.
- `public/sounds/` — efek suara (`anjay`, `hallo`, `kentut`, `winner`).

## Protokol WebSocket

Klien → server: `{type:'connect', username}`, `{type:'sound-ended', soundId}`.
Server → klien: `status` (idle/connecting/connected/error), `error`, `play-sound`, `stop-sound`, `floating-photo`, `big-photo`, `roomUser`.

## Bingkai gift

`server.js` menghitung `diamondCount * repeatCount`, lalu `giftTier`:

| diamond | bingkai |
| --- | --- |
| < 10 | VIP 1 |
| 10–49 | VIP 2 |
| 50–199 | VIP 3 |
| 200–999 | VIP 4 |
| >= 1000 | VIP 5 |

Foto besar hanya dikirim saat hadiah dianggap final: `repeatEnd` bernilai benar, atau hadiah `streakable === false` (hadiah tunggal kadang datang tanpa `repeatEnd`).

`big-photo` membawa `giftTier`; klien memasang `public/frames/vipN.png` di atas avatar. Lebar avatar 49,6% dari kotak bingkai (diameter lubang bingkai) dan dipusatkan, jadi foto menutup rapat sampai logam bingkai. Kalau bingkai diubah, jalankan ulang `scripts/extract-frames.py` dan sesuaikan `HOLE_DIAMETER_FRACTION` yang dicetak pada CSS `.big-photo-avatar`.

## Popup setelan

Markup memakai kelas `.sp-*` (header, badge, field, switch, tombol) dengan tema gelap 3D: panel kaca, cincin gradien, kolom input inset, saklar 3D, tombol bertekan. Id yang dipakai JS tidak boleh diganti: `settingsPopup`, `overlay`, `settingsButton`, `usernameInput`, `usernameField`, `usernameError`, `backgroundSelect`, `enableBackground`, `connectButton`, `closeButton`, `closeButtonTop`.

Berkas `IMG_*.png` di root adalah berkas pribadi pengguna: sudah masuk `.gitignore`, jangan di-commit, jangan disalin ke `public/`, jangan diunggah.

## Aturan tampilan yang tidak boleh diubah

- Tombol ⚙ kanan bawah harus tetap **polos**: tanpa background, border, bayangan, atau kotak kaca. Ukurannya kecil dan warnanya sengaja samar (`rgba(255,255,255,.3)`) supaya tidak mencolok di layar. Jangan "memperindah" tombol ini.
- Blok `#status` tidak menampilkan info koneksi (`connecting`/`connected`). Hanya pesan error yang muncul, maksimal 8 detik, lalu hilang sendiri. Pesan "klik untuk mengaktifkan suara" tetap tampil sampai pengguna mengklik.

## Lapisan z-index

Konten (foto melayang 1000, foto besar 2000) selalu di bawah kontrol UI (tombol setelan 3000, overlay 3001, popup 3002). Jangan menaikkan z-index konten melebihi UI, popup setelan akan tertutup.

## Uji

- `curl localhost:PORT/health` → `{status:'ok', sounds:n}`; rute tak dikenal → 404.
- Alur WS bisa diuji dengan `ws` dari Node: kirim `connect`, amati `status` idle → connecting → error bila akun tidak live.
- Untuk menguji gift tanpa live sungguhan, jalankan `server.js` dengan konektor palsu: ganti isi `require.cache` untuk `tiktok-live-connector` dengan kelas `EventEmitter` yang `connect()`-nya resolve, lalu `emit('gift', {user, gift:{name,diamondCount}, repeatCount, repeatEnd:1})`.
