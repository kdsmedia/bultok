// Payload QRIS dinamis (EMVCo).
//
// Kode QRIS statis milik merchant tidak boleh dipakai apa adanya untuk tagihan
// bernominal: tag 54 (jumlah) harus disisipkan pada urutan tag yang benar lalu
// CRC-16 di tag 6304 dihitung ulang. Semua perhitungan dilakukan di server dari
// nominal transaksi di database, bukan dari angka yang dikirim browser.

// CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) seperti dipakai EMVCo.
function crc16(data) {
    let crc = 0xFFFF;
    for (let i = 0; i < data.length; i += 1) {
        crc ^= data.charCodeAt(i) << 8;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) : (crc << 1);
            crc &= 0xFFFF;
        }
    }
    return (crc & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
}

function tlvLength(value) {
    return String(value.length).padStart(2, '0');
}

// Membaca deretan TLV tanpa CRC tambahan (payload harus sudah dibersihkan).
function parseTlv(payload) {
    const fields = [];
    let index = 0;
    while (index + 4 <= payload.length) {
        const tag = payload.slice(index, index + 2);
        const length = Number(payload.slice(index + 2, index + 4));
        if (!/^\d{2}$/.test(tag) || !Number.isFinite(length)) {
            throw new Error(`Tag QRIS tidak valid pada posisi ${index}`);
        }
        const value = payload.slice(index + 4, index + 4 + length);
        if (value.length !== length) {
            throw new Error(`Panjang nilai tag ${tag} tidak sesuai`);
        }
        fields.push({ tag, value });
        index += 4 + length;
    }
    if (index !== payload.length) {
        throw new Error('Payload QRIS berakhir tidak tepat');
    }
    return fields;
}

function stripCrc(payload) {
    const text = String(payload || '').trim();
    if (!text) {
        throw new Error('Payload QRIS kosong');
    }
    const withoutCrc = text.endsWith('6304') ? text : text.slice(0, -4);
    const base = withoutCrc.endsWith('6304') ? withoutCrc : `${withoutCrc}6304`;
    return base;
}

function serialize(fields) {
    return [...fields]
        .sort((a, b) => Number(a.tag) - Number(b.tag))
        .map((field) => `${field.tag}${tlvLength(field.value)}${field.value}`)
        .join('');
}

// tag 6304 wajib ada sebelum empat digit CRC (CRC dihitung termasuk tag itu).
function withCrc(base) {
    const withTag = base.endsWith('6304') ? base : `${base}6304`;
    return `${withTag}${crc16(withTag)}`;
}

function verify(payload) {
    try {
        const text = String(payload || '').trim();
        if (!text.startsWith('000201')) {
            return { ok: false, reason: 'Payload bukan QRIS (tag 00 tidak dikenal)' };
        }
        const base = stripCrc(text);
        const expected = crc16(base);
        const provided = text.slice(-4).toUpperCase();
        if (expected !== provided) {
            return { ok: false, reason: `CRC QRIS tidak cocok (${provided} != ${expected})` };
        }
        const fields = parseTlv(base.slice(0, -4));
        const tags = new Set(fields.map((field) => field.tag));
        for (const required of ['00', '53', '58', '59', '60']) {
            if (!tags.has(required)) {
                return { ok: false, reason: `Tag wajib ${required} tidak ada` };
            }
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: err.message };
    }
}

// Ringkasan merchant untuk ditampilkan di halaman pembayaran.
function merchant(payload) {
    try {
        const fields = parseTlv(stripCrc(payload).slice(0, -4));
        const get = (tag) => (fields.find((field) => field.tag === tag) || {}).value || '';
        return { name: get('59'), city: get('60'), currency: get('53') };
    } catch (err) {
        return { name: '', city: '', currency: '' };
    }
}

// QRIS statis -> dinamis: sisipkan/ganti tag 54 lalu hitung ulang CRC.
function buildDynamic(payload, amount) {
    const nominal = Math.round(Number(amount));
    if (!Number.isFinite(nominal) || nominal <= 0) {
        throw new Error('Nominal QRIS harus lebih dari 0');
    }
    const base = stripCrc(payload);
    const fields = parseTlv(base.slice(0, -4)).filter((field) => field.tag !== '54');

    // tag 54 = jumlah pembayaran, tanpa desimal (Rupiah)
    fields.push({ tag: '54', value: String(nominal) });
    return withCrc(serialize(fields));
}

module.exports = { crc16, parseTlv, verify, merchant, buildDynamic, stripCrc };
