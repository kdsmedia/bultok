#!/usr/bin/env bash
# Terapkan aturan Firebase (Firestore dan Realtime Database) untuk project BULTOK.
#
# Aplikasi ini tidak memakai database cloud: data ada di berkas JSON pada folder
# data/ dan hanya disentuh server. Aturan di firebase/ karena itu menolak semua
# akses klien, jadi jalankan skrip ini sekali per project (dan setiap kali isi
# berkas aturan berubah) supaya tidak ada koleksi/bucket yang terbuka.
#
# Pemakaian:
#   scripts/deploy-firebase-rules.sh              # deploy ke project default
#   scripts/deploy-firebase-rules.sh --check      # validasi berkas tanpa jaringan
#   FIREBASE_PROJECT=bultok-dbec2 scripts/deploy-firebase-rules.sh
#   FIREBASE_TOKEN=... scripts/deploy-firebase-rules.sh   # untuk CI tanpa login
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PROJECT="${FIREBASE_PROJECT:-$(node -e "const fs=require('fs');process.stdout.write(JSON.parse(fs.readFileSync('.firebaserc','utf8')).projects.default)")}"
CHECK_ONLY=0

for arg in "$@"; do
    case "$arg" in
        --check|-c) CHECK_ONLY=1 ;;
        --project=*) PROJECT="${arg#*=}" ;;
        -h|--help)
            sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            echo "argumen tidak dikenal: $arg" >&2
            exit 2
            ;;
    esac
done

echo "Berkas aturan:"
for file in firebase/firestore.rules firebase/database.rules.json; do
    if [[ ! -f "$file" ]]; then
        echo "  hilang: $file" >&2
        exit 1
    fi
    echo "  ok  $file"
done

if [[ "$CHECK_ONLY" == "1" ]]; then
    node scripts/test-rules.js
    exit $?
fi

command -v npx >/dev/null 2>&1 || {
    echo "npx tidak ditemukan; pasang Node.js 20+ lebih dulu" >&2
    exit 1
}

CLI=(npx --yes firebase-tools@latest)
if [[ -n "${FIREBASE_TOKEN:-}" ]]; then
    CLI+=(--token "$FIREBASE_TOKEN")
fi

echo
echo "Deploy aturan ke project ${PROJECT}..."
"${CLI[@]}" deploy --only firestore:rules,database --project "$PROJECT" --non-interactive

echo
echo "Selesai. Aturan Firestore dan Realtime Database sudah dikunci untuk ${PROJECT}."
echo "Catatan: layanan yang belum pernah diaktifkan di project akan dilaporkan dilewati; itu tidak masalah."
echo "Firebase Storage sengaja tidak dipakai karena termasuk fitur berbayar."
