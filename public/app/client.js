// Pembantu bersama halaman akun BULTOK: panggilan API, format Rupiah/waktu
// (WIB), label status, dan penjaga sesi.
const SID = (() => {
    const TIMEZONE = 'Asia/Jakarta';

    async function api(path, options = {}) {
        const response = await fetch(`/api${path}`, {
            credentials: 'same-origin',
            headers: options.body ? { 'content-type': 'application/json' } : undefined,
            method: options.method || (options.body ? 'POST' : 'GET'),
            body: options.body ? JSON.stringify(options.body) : undefined
        });
        let payload = null;
        try {
            payload = await response.json();
        } catch (err) {
            payload = null;
        }
        if (!response.ok) {
            const error = new Error((payload && payload.error) || 'Permintaan gagal.');
            error.status = response.status;
            error.code = payload && payload.code;
            error.payload = payload;
            // Sesi berakhir di tengah pemakaian (mis. panel admin terbuka lama):
            // kembalikan pengguna ke halaman login, jangan hanya menampilkan pesan galat.
            if (response.status === 401 && !path.startsWith('/auth/')) {
                window.location.replace('/login.html');
            }
            throw error;
        }
        return payload;
    }

    function rupiah(value) {
        return `Rp${Number(value || 0).toLocaleString('id-ID')}`;
    }

    function dateTime(value) {
        if (!value) {
            return '-';
        }
        try {
            return new Date(value).toLocaleString('id-ID', {
                timeZone: TIMEZONE,
                day: 'numeric',
                month: 'long',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
            }) + ' WIB';
        } catch (err) {
            return value;
        }
    }

    function dateOnly(value) {
        if (!value) {
            return '-';
        }
        try {
            return new Date(value).toLocaleDateString('id-ID', {
                timeZone: TIMEZONE,
                day: 'numeric',
                month: 'long',
                year: 'numeric'
            });
        } catch (err) {
            return value;
        }
    }

    const STATUS_TEXT = {
        MENUNGGU_PEMBAYARAN: 'Menunggu pembayaran',
        PEMBAYARAN_TERDETEKSI: 'Pembayaran terdeteksi',
        MENUNGGU_KONFIRMASI: 'Menunggu konfirmasi admin',
        BERHASIL: 'Pembayaran berhasil',
        DITOLAK: 'Pembayaran ditolak',
        KEDALUWARSA: 'Transaksi kedaluwarsa',
        DIBATALKAN: 'Transaksi dibatalkan',
        AKTIF: 'Aktif',
        BELUM_BERLANGGANAN: 'Belum berlangganan',
        MENUNGGU_KONFIRMASI_ADMIN: 'Menunggu konfirmasi admin',
        TRANSAKSI_KEDALUWARSA: 'Transaksi kedaluwarsa'
    };

    const STATUS_VARIANT = {
        BERHASIL: 'ok',
        AKTIF: 'ok',
        MENUNGGU_PEMBAYARAN: 'warn',
        PEMBAYARAN_TERDETEKSI: 'warn',
        MENUNGGU_KONFIRMASI: 'warn',
        MENUNGGU_KONFIRMASI_ADMIN: 'warn',
        DITOLAK: 'bad',
        KEDALUWARSA: 'bad',
        DIBATALKAN: 'muted',
        BELUM_BERLANGGANAN: 'muted',
        TRANSAKSI_KEDALUWARSA: 'muted'
    };

    function statusLabel(status) {
        return STATUS_TEXT[status] || status || '-';
    }

    function badge(status) {
        const variant = STATUS_VARIANT[status] || 'muted';
        return `<span class="sid-badge ${variant}">${statusLabel(status)}</span>`;
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    async function me() {
        try {
            return await api('/auth/me');
        } catch (err) {
            if (err.status === 401) {
                return null;
            }
            throw err;
        }
    }

    async function requireUser() {
        const session = await me();
        if (!session) {
            window.location.replace('/login.html');
            return null;
        }
        return session;
    }

    async function logout() {
        try {
            await api('/auth/logout', { body: {} });
        } finally {
            window.location.replace('/login.html');
        }
    }

    // Halaman akun dipakai seperti layar aplikasi: zoom di luar 100% dimatikan
    // supaya tata letak tetap presisi. Pinch sudah ditahan lewat touch-action di
    // ui.css, di sini sisanya (Ctrl+roda, Ctrl +/-/0, gesture Safari).
    function lockZoom() {
        let viewport = document.querySelector('meta[name="viewport"]');
        if (!viewport) {
            viewport = document.createElement('meta');
            viewport.setAttribute('name', 'viewport');
            document.head.appendChild(viewport);
        }
        viewport.setAttribute('content',
            'width=device-width, initial-scale=1, maximum-scale=1, minimum-scale=1, user-scalable=no, viewport-fit=cover');

        window.addEventListener('wheel', (event) => {
            if (event.ctrlKey || event.metaKey) {
                event.preventDefault();
            }
        }, { passive: false });

        window.addEventListener('keydown', (event) => {
            if (!(event.ctrlKey || event.metaKey)) {
                return;
            }
            if (['+', '-', '=', '_', '0'].includes(event.key)) {
                event.preventDefault();
            }
        });

        ['gesturestart', 'gesturechange', 'gestureend'].forEach((type) => {
            document.addEventListener(type, (event) => event.preventDefault(), { passive: false });
        });
    }

    function toast(message, variant = 'info') {
        const box = document.getElementById('sidToast');
        if (!box) {
            return;
        }
        box.className = `sid-alert ${variant}`;
        box.textContent = message;
        box.hidden = false;
        clearTimeout(box._timer);
        box._timer = setTimeout(() => {
            box.hidden = true;
        }, 6000);
    }

    return { api, rupiah, dateTime, dateOnly, statusLabel, badge, escapeHtml, me, requireUser, logout, toast, lockZoom, TIMEZONE };
})();
