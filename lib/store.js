const fs = require('fs');
const path = require('path');

// Penyimpanan JSON sederhana: satu berkas per koleksi, ditulis atomik
// (tulis ke berkas sementara lalu rename) supaya data tidak rusak saat proses
// berhenti di tengah penulisan. Node hanya menjalankan satu thread, jadi
// mutasi sinkron di dalam write() aman dari balapan antarpeminta.
function createCollection(name, fallback, options = {}) {
    const dir = options.dir;
    const file = path.join(dir, `${name}.json`);
    let cached = null;

    function read() {
        if (cached !== null) {
            return cached;
        }
        try {
            cached = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (err) {
            cached = typeof fallback === 'function' ? fallback() : fallback;
        }
        return cached;
    }

    function flush() {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(read(), null, 2));
        fs.renameSync(tmp, file);
    }

    return {
        read,
        write(mutator) {
            const result = mutator(read());
            flush();
            return result;
        },
        flush,
        file
    };
}

function createStore(dir) {
    const collections = new Map();

    function collection(name, fallback) {
        if (!collections.has(name)) {
            collections.set(name, createCollection(name, fallback, { dir }));
        }
        return collections.get(name);
    }

    return { dir, collection };
}

module.exports = { createStore };

