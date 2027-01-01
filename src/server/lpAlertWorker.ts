import 'dotenv/config';
import { lpAlertPath } from '../shared/lpAlerts.js';
import Database from 'better-sqlite3';
import { setTimeout as pause } from 'node:timers/promises';
import { Connection, PublicKey } from '@solana/web3.js';
import { lpNumber, lpRecord, lpRows, lpProtocols, lpSum } from '../shared/lpCenter.js';
import { mintLabel, scannerAddress } from '../shared/screening.js';
import { logger } from './logger.js';
import { scannerAccount, scannerClient } from './providers/screening.js';
import { fetchDlmmPositionDetails } from './providers/meteoraDlmm.js';
import { lpCenterSource } from './routes/lpCenter.js';
import { listWallets } from './services/walletRegistry.js';
import { alertSettings, drainPush, readAlertState, saveAlertState, vapidDetails } from './services/lpAlertStore.js';
import { consumeScannerEvents, fresh, orderSignals, pnlSignals, proximity, rangeSignals, sourceHealth, sourceOutcome, watchSignals } from './services/lpAlertSignals.js';

const db = new Database(process.env.DATABASE_PATH ?? './data/app.db', { fileMustExist: true });
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=1000');
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='lp_alert_state'").get()) throw new Error('Run the FinTrack database migration first.');
const scanner = scannerClient();
const push = vapidDetails();
let stopped = false;
for (const name of ['SIGTERM', 'SIGINT'] as const) process.once(name, () => { stopped = true; });
const rpcUrl = process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com';
const ws = process.env.LP_ALERT_RPC_WS_URL ? new Connection(rpcUrl, { commitment: 'confirmed', wsEndpoint: process.env.LP_ALERT_RPC_WS_URL }) : null;
const subscriptions = new Map<string, number>();
let wakeAt = 0;
const interval = Math.min(120_000, Math.max(5000, Number(process.env.LP_ALERT_POLL_MS) || 10000));
const wallets = () => listWallets(db).filter(row => row.network_type === 'solana');
async function read(query: Parameters<typeof lpCenterSource>[0], size = 100) {
  const response = await fetch(lpCenterSource(query, size), { signal: AbortSignal.timeout(4000), redirect: 'error' });
  if (!response.ok) {
    const retry = response.headers.get('retry-after') ?? '';
    throw Object.assign(new Error('Meteora data request failed'), { status: response.status,
      wait: (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) || 0 });
  }
  const remaining = response.headers.get('x-ratelimit-remaining');
  if (remaining !== null && Number(remaining) <= 2) await pause(2500);
  return lpRecord(await response.json());
}

async function pages(query: Parameters<typeof lpCenterSource>[0], field: string, cap = 20) {
  const records = [];
  for (let page = 1; page <= cap; page++) {
    const result = await read({ ...query, page });
    if (!Array.isArray(result[field])) throw new Error('Meteora page incomplete');
    records.push(...lpRows(result[field]));
    if (result.hasNext === false || (result.hasNext !== true && Number(result.pages) <= page)) return records;
    if (result[field].length === 0) return records;
  }
  throw new Error('Meteora page ceiling reached');
}

const query = (wallet: string, protocol: typeof lpProtocols[number]) =>
  ({ wallet, protocol, resource: 'positions' as const, period: '1d' as const, status: 'open' as const, page: 1 });
const quote = (x: unknown, y: unknown) => typeof x === 'string' && typeof y === 'string' ?
  `${mintLabel(y)} per ${mintLabel(x)}` : 'Y/X';
const route = (wallet: string, pool: string, tab: string, product: string, item: string, status = 'open') =>
  lpAlertPath + '?' + new URLSearchParams({ wallet, walletPool: pool, tab, product, item, status });

async function classicRanges() {
  const found = new Set<string>();
  let failed = false;
  for (const { address: wallet } of wallets()) {
    try {
      const positions = await fetchDlmmPositionDetails(wallet);
      const now = Date.now();
      for (const p of positions) {
        found.add(p.pool_address);
        found.add(p.position_address);
        const basis = p.price_basis;
        if (!basis || ![p.lower_bin, p.upper_bin, p.active_bin, basis.bin_step, basis.decimals_x, basis.decimals_y].every(Number.isSafeInteger) ||
            basis.bin_step <= 0 || basis.decimals_x < 0 || basis.decimals_y < 0) continue;
        const price = (bin: number) => Math.exp(bin * Math.log1p(basis.bin_step / 10000) + (basis.decimals_x - basis.decimals_y) * Math.LN10);
        const pair = [p.token_x_mint, p.token_y_mint].map(mintLabel).join('/');
        saveAlertState(db, 'pool-price:' + p.pool_address, { price: price(p.active_bin), at: now });
        db.transaction(() => rangeSignals(db, { key: p.position_address, pair, occurred: now, observed: now,
          href: route(wallet, p.pool_address, 'overview', 'dlmm', p.position_address) },
        alertSettings(db, 'wallet:' + wallet, 'pool:' + p.pool_address, 'position:' + p.position_address),
        price(p.lower_bin), price(p.upper_bin), price(p.active_bin), quote(p.token_x_mint, p.token_y_mint))).immediate();
      }
    } catch (error) { failed = true; logger.warn({ source: 'DLMM RPC' }, 'Alert reconciliation failed'); }
  }
  if (ws && !stopped) {
    for (const address of [...found].slice(0, 100)) if (!subscriptions.has(address)) {
      subscriptions.set(address, ws.onAccountChange(new PublicKey(address), () => { wakeAt ||= Date.now(); }, 'confirmed'));
    }
    if (!failed) for (const [address, id] of subscriptions) if (!found.has(address)) {
      subscriptions.delete(address);
      await ws.removeAccountChangeListener(id).catch(() => undefined);
    }
  }
  if (failed) throw new Error('DLMM RPC snapshot unavailable');
}

async function indexedPositions(protocol: typeof lpProtocols[number]) {
  const pro = protocol === 'dlmm-pro';
  for (const { address: wallet } of wallets()) {
    const base = query(wallet, protocol);
    const groups = await pages(base, pro ? 'data' : 'pools');
    for (const group of groups) {
      const pool = group.poolAddress ?? group.pool_address;
      if (typeof pool !== 'string' || !scannerAddress.test(pool)) continue;
      const rows = await pages({ ...base, pool }, pro ? 'data' : 'positions');
      const now = Date.now();
      for (const row of rows) {
        const address = row[pro ? 'position_address' : 'positionAddress'];
        if (typeof address !== 'string' || !scannerAddress.test(address)) continue;
        const settings = alertSettings(db, 'wallet:' + wallet, 'pool:' + pool, 'position:' + address);
        const c = { key: address, pair: typeof group.tokenX === 'string' && typeof group.tokenY === 'string' ?
          `${group.tokenX}/${group.tokenY}` : String(lpRecord(group.pool).pair_name ?? mintLabel(pool)),
          occurred: now, observed: now, href: route(wallet, pool, 'overview', protocol, address) };
        db.transaction(() => {
          if (pro) {
            const time = lpNumber(row.updated_at);
            const price = lpNumber(lpRecord(group.pool).pool_price);
            const ranges = lpRows(row.current_ranges);
            if (time !== null && price !== null && fresh(now, time * 1000, 120_000)) {
              ranges.forEach((range, i) => {
                const low = lpNumber(range.min_price), high = lpNumber(range.max_price);
                if (low !== null && high !== null) rangeSignals(db, { ...c, key: address + ':' + i, occurred: time * 1000 },
                  settings, low, high, price, 'Y/X', true);
              });
            }
          }
          pnlSignals(db, c, settings, row, pro);
        }).immediate();
      }
    }
  }
}

async function indexOrders(protocol: typeof lpProtocols[number], closed: boolean) {
  for (const { address: wallet } of wallets()) {
    const base = { ...query(wallet, protocol), resource: 'orders' as const, status: closed ? 'closed' as const : 'open' as const };
    const pending = new Map<string, Record<string, unknown>>();
    const groups = closed ? lpRows((await read(base)).data) : await pages(base, 'data');
    for (const group of groups) {
      const meta = lpRecord(group.pool);
      const pool = meta.pool_address;
      if (typeof pool !== 'string' || !scannerAddress.test(pool)) continue;
      const rows = closed ? lpRows((await read({ ...base, pool })).data) : await pages({ ...base, pool }, 'data');
      const now = Date.now();
      let snapshot = readAlertState<{ price: number; at: number }>(db, 'pool-price:' + pool);
      if (!closed && scanner && rows.length && (!snapshot || !fresh(now, snapshot.at, 20_000))) {
        const detail = await scanner('/pools/' + pool).catch(() => null);
        const identity = lpRecord(detail?.pool);
        const signal = lpRecord(detail?.scanner);
        const observed = Number(signal.priceObservedAt) * 1000;
        const value = lpNumber(signal.price);
        if (identity.address === pool && identity.product === protocol && typeof identity.inverted === 'boolean' &&
            signal.priceFresh === true && fresh(Date.now(), observed, 60_000) && value !== null && value > 0) {
          snapshot = { price: identity.inverted ? 1 / value : value, at: observed };
        }
      }
      for (const row of rows) {
        const id = row.limit_order_address;
        const signature = row.opened_at_signature;
        const fill = lpNumber(row.filled_pct);
        if (typeof id !== 'string' || !scannerAddress.test(id) || typeof signature !== 'string' || !signature || fill === null) continue;
        if (!closed && fill === 100) pending.set(id + ':' + signature, row);
        const occurred = closed ? Number(row.last_closed_at) * 1000 : now;
        if (!fresh(now, occurred, 3_600_000)) continue;
        const c = { key: `${id}:${signature}`, pair: String(meta.pair_name ?? mintLabel(pool)),
          href: route(wallet, pool, 'orders', protocol, id, base.status), occurred, observed: now };
        const settings = alertSettings(db, 'wallet:' + wallet, 'pool:' + pool, 'order:' + id);
        const low = lpNumber(row.lower_pool_price), high = lpNumber(row.upper_pool_price);
        const currentText = snapshot && fresh(Date.now(), snapshot.at, 60_000) && snapshot.price > 0 && Number.isFinite(snapshot.price) ?
          `Harga ${snapshot.price.toPrecision(8)} Y/X` : '';
        const target = low !== null && high !== null ? `Target ${low.toPrecision(8)}–${high.toPrecision(8)} Y/X` : '';
        db.transaction(() => orderSignals(db, c, settings, fill, closed, [currentText, target].filter(Boolean).join(' · '))).immediate();
        if (!closed && fill < 100 && low !== null && high !== null && low > 0 && high >= low) {
          if (!snapshot || !currentText) continue;
          const current = snapshot.price;
          const distance = current < low ? (low / current - 1) * 100 : current > high ? (1 - high / current) * 100 : 0;
          proximity(db, c, 'order_near', distance, settings.orderPct,
            `Harga ${current.toPrecision(8)} Y/X · ${target} · Jarak ${distance.toFixed(2)}%`, settings);
        }
      }
    }
    if (!closed) saveAlertState(db, 'withdrawal:' + protocol + ':' + wallet, {
      at: Date.now(),
      usd: lpSum([...pending.values()].map(row => row.total_filled_amount_usd)),
      sol: lpSum([...pending.values()].map(row => row.total_filled_amount_sol)),
    });
  }
}

async function scannerFeed() {
  if (!scanner) return;
  const cursor = readAlertState<number>(db, 'scanner:cursor') ?? 0;
  const page = await scanner('/events', new URLSearchParams({ after: String(cursor), limit: '100' }));
  consumeScannerEvents(db, page, Date.now());
  return page.hasMore === true;
}

async function syncScannerProfile() {
  if (!scanner) return;
  const rows = wallets();
  const selected = readAlertState<string>(db, 'scanner:wallet');
  const wallet = rows.find(row => row.address === selected)?.address ?? rows[0]?.address ?? null;
  const latest = await scanner('/profile', undefined, scannerAccount);
  const profile = lpRecord(latest.profile);
  const prior = new Map(lpRows(profile.watchlist).map(row => [row.address, row.product]));
  const watches = db.prepare("SELECT substr(key,7) AS address FROM lp_alert_state WHERE key LIKE 'watch:%' ORDER BY value DESC LIMIT 15").all() as { address: string }[];
  const watchlist = lpRows(await Promise.all(watches.map(async ({ address }) => {
    const product = prior.get(address) ?? lpRecord((await scanner('/pools/' + address).catch(() => null))?.pool).product;
    return { address, product };
  }))).filter(row => row.product === 'dlmm' || row.product === 'dlmm-pro');
  const filters = lpRecord(profile.filters);
  if ((profile.wallet ?? null) === wallet && watches.length === prior.size &&
      watchlist.every(row => prior.get(row.address) === row.product)) return;
  await scanner('/profile', undefined, scannerAccount, { wallet, watchlist, filters });
}

let watchIndex = 0;
async function watchPools() {
  if (!scanner) return;
  const rows = db.prepare("SELECT substr(key,7) AS address FROM lp_alert_state WHERE key LIKE 'watch:%' ORDER BY key").all() as { address: string }[];
  if (!rows.length) return;
  const batch = rows.slice(watchIndex, watchIndex + 4);
  watchIndex = watchIndex + 4 < rows.length ? watchIndex + 4 : 0;
  await Promise.all(batch.map(async ({ address }) => {
    const detail = await scanner('/pools/' + address);
    db.transaction(() => watchSignals(db, address, detail, Date.now())).immediate();
  }));
}

async function loop(name: string, delay: number, run: () => Promise<unknown>, wake = false) {
  let failures = 0;
  while (!stopped) {
    const began = Date.now();
    let more = false, backoff = 0;
    try {
      more = await run() === true;
      sourceHealth(db, name, 'ok', Date.now());
      failures = 0;
    } catch (error) {
      const upstream = error as { status?: number; wait?: number };
      failures++;
      const outcome = sourceOutcome(error);
      sourceHealth(db, name, outcome, Date.now());
      backoff = Math.min(120_000, delay * 2 ** Math.min(5, failures));
      backoff = Math.max(backoff, upstream.wait ?? 0);
      logger.warn({ source: name, outcome, status: upstream.status }, 'LP alert source delayed');
    }
    const deadline = Math.max(Date.now() + (more ? 25 : 50), began + (more ? 0 : Math.max(delay, backoff)));
    while (!stopped && Date.now() < deadline) {
      if (wake && !backoff && wakeAt && Date.now() - began >= 5000) { wakeAt = 0; break; }
      await pause(Math.min(500, Math.max(0, deadline - Date.now())));
    }
  }
}

async function scannerHealth() {
  if (scanner && (await scanner('/health')).healthy !== true) throw Object.assign(new Error('Scanner heartbeat delayed'), { code: 'stale' });
}

logger.info({ scanner: !!scanner, push: !!push, ws: !!ws, interval }, 'LP alert worker started');
try {
  await Promise.all([
    loop('Worker', 1000, async () => {
      saveAlertState(db, 'heartbeat', Date.now());
      if (push) await drainPush(db, push);
    }),
    loop('ScreeningLP feed', 1000, scannerFeed),
    loop('ScreeningLP watchlist', 3000, watchPools),
    loop('ScreeningLP profil', 30_000, syncScannerProfile),
    loop('ScreeningLP worker', 5000, scannerHealth),
    loop('DLMM RPC', interval, classicRanges, true),
    ...lpProtocols.flatMap(product => [
      loop(product + ' posisi', Math.max(interval, 20000), () => indexedPositions(product)),
      loop(product + ' order aktif', interval, () => indexOrders(product, false)),
      loop(product + ' order ditutup', Math.max(interval, 30000), () => indexOrders(product, true)),
    ]),
  ]);
} finally {
  if (ws) await Promise.allSettled([...subscriptions.values()].map(id => ws.removeAccountChangeListener(id)));
  db.close();
}
