#!/usr/bin/env bash
set +x
set -Eeuo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
app=dompet-saya
worker=fintrack-lp-alerts
branch=codex/fintrack-midnight-crypto
scanner_env="$HOME/screening/screeningLP/technical-scanner/.env"
target="${1:?Pass the verified FinTrack commit}"
[[ "$(id -un)" == ubuntu && "$target" =~ ^[a-f0-9]{40}$ ]] || fail "Gunakan sesi ubuntu dan hash commit lengkap."
pid="$(pm2 pid "$app")"
[[ "$pid" =~ ^[1-9][0-9]*$ ]] || fail "Proses FinTrack $app tidak ditemukan."
cd "$(readlink -e "/proc/$pid/cwd")"
project="$PWD"
[[ "$(git rev-parse --show-toplevel)" == "$project" ]] || fail "CWD PM2 bukan root FinTrack."
case "$(git remote get-url origin)" in
  https://github.com/Mavour/fintrack.git|git@github.com:Mavour/fintrack.git|https://github.com/Mavour/fintrack) ;;
  *) fail "Origin PM2 tidak cocok dengan FinTrack." ;;
esac
[[ "$(git branch --show-current)" == "$branch" ]] || fail "Checkout VPS tidak berada di $branch."
git diff --quiet -- && git diff --cached --quiet -- || fail "Checkout memiliki perubahan tracked."
[[ -r .env && -r "$scanner_env" ]] || fail "File konfigurasi FinTrack atau ScreeningLP tidak dapat dibaca."
[[ -f data/app.db && -f ecosystem.config.cjs ]] || fail "Konfigurasi FinTrack atau database PM2 default belum ditemukan."
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)'

export FINTRACK_DEPLOY_PID="$pid"
node --input-type=module <<'NODE'
import { readFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
const raw = readFileSync('/proc/' + process.env.FINTRACK_DEPLOY_PID + '/environ', 'utf8').split('\0');
const value = key => raw.find(line => line.startsWith(key + '='))?.slice(key.length + 1);
if (realpathSync(value('DATABASE_PATH') ?? './data/app.db') !== realpathSync('./data/app.db') ||
    (value('PORT') ?? '3100') !== '3100') throw Error('FinTrack PM2 memakai database/port khusus. Sesuaikan script sebelum deployment.');
NODE

listeners="$(ss -H -ltn 'sport = :9012' | awk '{print $4}')"
[[ -n "$listeners" ]] || fail "ScreeningLP tidak mendengarkan port 9012 pada VPS yang sama."
while IFS= read -r address; do
  [[ "$address" == '127.0.0.1:9012' || "$address" == '[::1]:9012' ]] || fail "Port 9012 harus tetap loopback."
done <<< "$listeners"
env -u SCANNER_API_TOKEN node --env-file="$scanner_env" --input-type=module <<'NODE'
const token = process.env.SCANNER_API_TOKEN;
if (!token) throw Error('SCANNER_API_TOKEN belum tersedia di konfigurasi ScreeningLP.');
const base = 'http://127.0.0.1:9012/internal/technical-scanner/v1';
const get = (path, authenticated = true) => fetch(base + path, {
  signal: AbortSignal.timeout(4000), redirect: 'error', headers: authenticated ? { Authorization: 'Bearer ' + token } : {},
});
try {
  const [anonymous, health, results] = await Promise.all([get('/results', false), get('/health'), get('/results?mode=dlmm&filter=all&limit=2')]);
  const h = await health.json(), r = await results.json();
  if (anonymous.status !== 401 || !health.ok || !results.ok || !h.healthy || !(h.worker?.freshPricePools > 0) || !(r.total > 0)) {
    throw Error('ScreeningLP belum memenuhi health/auth/freshness.');
  }
  console.log(JSON.stringify({ scanner: 'loopback', anonymous: 401, healthy: true, freshPools: h.worker.freshPricePools, total: r.total }));
} catch {
  process.exitCode = 1;
  console.error('Preflight ScreeningLP gagal. Periksa health worker dan izin file lokal.');
}
NODE

git fetch origin "$branch"
git merge-base --is-ancestor HEAD "$target" || fail "Deployment memerlukan fast-forward."
git merge-base --is-ancestor "$target" "origin/$branch" || fail "Commit tidak ditemukan di branch origin."
old="$(git rev-parse HEAD)"
backup="$(mktemp -d "$HOME/fintrack-before-lp-alerts-XXXXXXXX")"
install -m 600 .env "$backup/fintrack.env"
install -m 600 ecosystem.config.cjs "$backup/ecosystem.config.cjs"
printf '%s\n' "$old" > "$backup/revision"
printf '%s\n' "$project" > "$backup/project"
node --input-type=module - "$backup/app.db" <<'NODE'
import Database from 'better-sqlite3';
const db = new Database('./data/app.db', { readonly: true, fileMustExist: true });
try { await db.backup(process.argv[2]); } finally { db.close(); }
const saved = new Database(process.argv[2], { readonly: true, fileMustExist: true });
try { if (saved.pragma('quick_check', { simple: true }) !== 'ok') throw Error('Backup SQLite tidak valid.'); }
finally { saved.close(); }
NODE
chmod 600 "$backup/app.db"
printf 'Backup terverifikasi: %s\nRevisi sebelumnya: %s\n' "$backup" "$old"

git merge --ff-only "$target"
npm ci --no-audit --no-fund
npm run build
export FINTRACK_SCANNER_ENV="$scanner_env"
if ! node --input-type=module -e 'import fs from "node:fs";import {parse} from "dotenv";const e=parse(fs.readFileSync(".env"));process.exit(e.VAPID_SUBJECT ? 0 : 1)'; then
  read -r -p 'Kontak VAPID (mailto:alamat-email atau URL HTTPS situs): ' FINTRACK_VAPID_CONTACT
  export FINTRACK_VAPID_CONTACT
fi
node --input-type=module <<'NODE'
import fs from 'node:fs';
import { parse } from 'dotenv';
import webpush from 'web-push';
import { scannerClient } from './dist/server/providers/screening.js';
const file = fs.readFileSync('.env', 'utf8');
const existing = parse(file);
const desired = {
  SCANNER_API_URL: existing.SCANNER_API_URL || 'http://127.0.0.1:9012/internal/technical-scanner/v1',
  SCANNER_API_ENV_FILE: existing.SCANNER_API_ENV_FILE || process.env.FINTRACK_SCANNER_ENV,
  VAPID_SUBJECT: existing.VAPID_SUBJECT || process.env.FINTRACK_VAPID_CONTACT,
};
if (desired.SCANNER_API_URL !== 'http://127.0.0.1:9012/internal/technical-scanner/v1') throw Error('URL scanner FinTrack bukan loopback yang diverifikasi.');
if (!/^(mailto:[^\s@"]+@[^\s@"]+|https:\/\/[^\s"]+)$/.test(desired.VAPID_SUBJECT ?? '')) throw Error('Kontak VAPID tidak valid.');
if (Boolean(existing.VAPID_PUBLIC_KEY) !== Boolean(existing.VAPID_PRIVATE_KEY)) throw Error('Pasangan VAPID yang ada tidak lengkap.');
const keys = existing.VAPID_PUBLIC_KEY ? { publicKey: existing.VAPID_PUBLIC_KEY, privateKey: existing.VAPID_PRIVATE_KEY } : webpush.generateVAPIDKeys();
webpush.setVapidDetails(desired.VAPID_SUBJECT, keys.publicKey, keys.privateKey);
Object.assign(desired, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey });
const client = scannerClient({ ...existing, ...desired });
if (!client) throw Error('Konfigurasi scanner FinTrack tidak valid.');
try {
  const [health, results] = await Promise.all([client('/health'), client('/results', new URLSearchParams({ mode: 'dlmm', filter: 'all', limit: '2' }))]);
  if (!health.healthy || !Object.hasOwn(results, 'nextOffset') || !Array.isArray(results.data) || !results.data.length) throw Error('Data scanner belum siap.');
  const address = results.data[0].pool.address;
  const [detail, candles, trend, feed] = await Promise.all([
    client('/pools/' + address), client('/pools/' + address + '/candles'), client('/pools/' + address + '/supertrend'),
    client('/events', new URLSearchParams({ after: '0', limit: '1' })),
  ]);
  if (detail.pool.address !== address || candles.address !== address || trend.address !== address ||
      candles.priceUnit !== 'quote_per_base' || !candles.data.every(row => Object.hasOwn(row, 'supertrend')) ||
      candles.baseMint !== trend.baseMint || candles.quoteMint !== trend.quoteMint || !Number.isSafeInteger(feed.nextAfter)) {
    throw Error('Kontrak detail scanner berbeda.');
  }
  console.log(JSON.stringify({ fintrackScannerConnection: true, version: results.apiVersion, total: results.total,
    candleCount: candles.data.length, trendCount: trend.data.length, eventCursor: feed.nextAfter }));
} catch {
  console.error('Koneksi FinTrack ke ScreeningLP gagal. Konfigurasi belum berubah.');
  process.exit(1);
}
const additions = Object.entries(desired).filter(([key, value]) => existing[key] !== value);
if (additions.length) {
  const temp = '.env.lp-alerts-' + process.pid;
  try {
    fs.writeFileSync(temp, file + '\n# LP Center alerts\n' + additions.map(([k, v]) => k + '=' + JSON.stringify(v)).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, '.env');
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
NODE
unset FINTRACK_VAPID_CONTACT

npm run db:migrate
pm2 startOrRestart ecosystem.config.cjs --only "$app" --update-env
for attempt in {1..20}; do
  if curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:3100/health; then break; fi
  [[ "$attempt" != 20 ]] || fail "FinTrack gagal health check. Gunakan backup $backup."
  sleep 1
done
[[ "$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' 'http://127.0.0.1:3100/api/lp-screening?mode=dlmm&filter=all&sort=volume')" == 401 ]] ||
  fail "Endpoint screening tidak mengembalikan 401 untuk permintaan anonim."
read -rs -p 'Kode akses FinTrack untuk smoke test lokal (input tersembunyi): ' fintrack_code
printf '\n'
node --input-type=module 3<<<"$fintrack_code" <<'NODE'
import { readFileSync } from 'node:fs';
const password = readFileSync(3, 'utf8').replace(/\n$/, '');
const base = 'http://127.0.0.1:3100';
let cookie;
try {
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }), signal: AbortSignal.timeout(5000) });
  cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (!login.ok || !cookie) throw Error('Login smoke test ditolak.');
  const result = await fetch(base + '/api/lp-screening?mode=dlmm&filter=all&sort=volume', {
    headers: { cookie }, signal: AbortSignal.timeout(9000), redirect: 'error',
  });
  const body = await result.json();
  if (!result.ok || !['live', 'cache'].includes(body.state) || !body.value?.data?.length) throw Error('Rute FinTrack tidak mengembalikan pool scanner.');
  console.log(JSON.stringify({ fintrackScreening: result.status, state: body.state, poolCount: body.value.total }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (cookie) await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie }, signal: AbortSignal.timeout(3000) }).catch(() => undefined);
}
NODE
unset fintrack_code
pm2 startOrRestart ecosystem.config.cjs --only "$worker" --update-env
node --input-type=module <<'NODE'
import Database from 'better-sqlite3';
import { setTimeout } from 'node:timers/promises';
const db = new Database('./data/app.db', { readonly: true, fileMustExist: true });
const read = key => JSON.parse(db.prepare('SELECT value FROM lp_alert_state WHERE key=?').pluck().get(key) ?? 'null');
try {
  const start = Date.now();
  for (let n = 0; n < 25; n++) {
    const heartbeat = read('heartbeat');
    const scanner = read('health:ScreeningLP feed:status');
    const cursor = read('scanner:cursor');
    if (heartbeat >= start && scanner?.outcome === 'ok' && scanner.at >= start && Number.isSafeInteger(cursor)) {
      console.log(JSON.stringify({ alertWorker: 'alive', heartbeatAgeMs: Date.now() - heartbeat, scannerAgeMs: Date.now() - scanner.at, cursor }));
      break;
    }
    if (n === 24) throw Error('Worker belum mengonfirmasi heartbeat dan cursor scanner.');
    await setTimeout(1000);
  }
} finally { db.close(); }
NODE
pm2 save
printf 'FinTrack commit: %s\nBackup: %s\nLanjutkan Test Push pada PWA iPhone untuk bukti lock screen.\n' "$(git rev-parse HEAD)" "$backup"
