import { closedWinRate, lpNumber, lpPeriods, lpProtocols, lpRecord, lpRows, lpSum, lpTimezone, orderLifecycle, type LpRead, type LpRecord } from '../../shared/lpCenter.js';
import type { DlmmPosition } from '../../shared/meteoraDlmm.js';
import { icons } from '../components/icons.js';
import { api, isApiReadPaused } from '../lib/api.js';
import { dlmmPriceRange, indexedPriceRange } from '../lib/dlmmPriceRange.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { cashflow, chartPnl, distributionShape, lpOverview, positionMetrics, proDistributionShape } from '../lib/lpCenterData.js';
import { patchContent } from '../lib/patchContent.js';
import { getTheme, isPrivat, togglePrivat, toggleTheme } from '../lib/state.js';
import { scannerAddress, scannerFrames } from '../../shared/screening.js';
import { mountScreening, openPool } from './lpScreening.js';
import { openAlerts, openAlertSettings } from './lpAlerts.js';

const tabs = [
  ['overview', 'Ringkasan', icons.chart], ['orders', 'Limit Order', icons.receipt],
  ['screening', 'Screening', icons.search], ['history', 'Riwayat', icons.clock],
] as const;
type Tab = typeof tabs[number][0];
type Currency = 'USD' | 'SOL' | 'IDR';
type Protocol = typeof lpProtocols[number];
type Book = 'positions' | 'orders';
type Status = 'open' | 'closed';
type Wallet = { label: string; address: string };
type Registry = { wallets: Wallet[]; fx: { rate: number; at: string } | null };
const periods = ['24j', '7h', '30h', '1t', 'Semua'];
const notAvailable = 'Tidak tersedia';
const dateFormat = new Intl.DateTimeFormat('id-ID', { timeZone: lpTimezone, dateStyle: 'medium', timeStyle: 'short' });
const monthFormat = new Intl.DateTimeFormat('en-CA', { timeZone: lpTimezone, year: 'numeric', month: '2-digit' });
const priceFormat = new Intl.NumberFormat('id-ID', { maximumSignificantDigits: 8 });
const percentage = new Intl.NumberFormat('id-ID', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });
const formatMoney = {
  USD: new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'USD' }),
  SOL: new Intl.NumberFormat('id-ID', { maximumFractionDigits: 5 }),
  IDR: new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }),
};
const unavailable: LpRead<unknown> = { state: 'unavailable', at: null, value: null };
const publicWallets = new Map<string, Wallet>();
let selectedWallet = '';
let activeCenter: { root: HTMLElement; refresh: () => void; location: () => void } | undefined;

function date(value: unknown): string {
  if (value === null || value === undefined) return notAvailable;
  const numeric = lpNumber(value);
  const parsed = new Date(numeric === null ? String(value) : numeric * 1000);
  return Number.isFinite(parsed.getTime()) ? `${dateFormat.format(parsed)} WITA` : notAvailable;
}

function price(value: unknown): string {
  const n = lpNumber(value);
  return n !== null && n > 0 ? priceFormat.format(n) : notAvailable;
}

function shorten(address: unknown): string {
  return typeof address === 'string' ? `${address.slice(0, 6)}…${address.slice(-5)}` : notAvailable;
}

function appLink(pool: unknown, protocol: Protocol) {
  if (typeof pool !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) return '';
  return `<a href="https://app.meteora.ag/${protocol}/${pool}" target="_blank" rel="noopener noreferrer">Buka di Meteora ${icons.chevronRight}</a>`;
}

export function renderLpCenter(host: HTMLElement, background = false): void {
  if (activeCenter?.root.parentElement === host) {
    if (background) activeCenter.refresh();
    else activeCenter.location();
    return;
  }
  const root = document.createElement('div');
  root.className = 'lp-center';
  host.replaceChildren(root);
  let registry: Registry | undefined;
  let registryFailed = false;
  let tab: Tab = 'overview';
  let period = '30d';
  let currency: Currency = 'USD';
  let orderStatus: Status = 'open';
  let protocol: Protocol = 'dlmm';
  let calendar = false;
  let month = monthFormat.format(new Date());
  let message = '';
  let deepPool = '';
  let deepFrame = '';
  let deepItem = '';
  let deepWallet = '';
  let detailPool = '';
  let openedHash = '';
  const records = new Map<string, LpRead<unknown>>();
  const pending = new Set<string>();
  const updated = new Map<string, number>();
  const pages = new Map<string, number>();
  const poolDetails = new Map<string, { book: Book; status: Status; protocol: Protocol; pool: string }>();
  const expanded = new Set<string>();
  const unit = () => currency === 'SOL' ? 'sol' : 'usd';
  const lookup = (resource: string, params: Record<string, string> = {}) =>
    '/api/lp-center?' + new URLSearchParams({ resource, wallet: selectedWallet, ...params });
  const groupsPath = (book: Book, status: Status, product: Protocol, pool?: string, page = 1) =>
    lookup(book, { protocol: product, status, page: String(page), ...(pool ? { pool } : {}) });
  const pageKey = (book: Book, status: Status, product: Protocol, pool = '') => [selectedWallet, book, status, product, pool].join('|');
  let paintFrame = 0;

  function schedulePaint() {
    if (paintFrame || !root.isConnected) return;
    paintFrame = requestAnimationFrame(() => {
      paintFrame = 0;
      if (root.isConnected) paint();
    });
  }

  function read(path: string, force = false) {
    if (!selectedWallet || pending.has(path) || (!force && Date.now() - (updated.get(path) ?? 0) < 55_000)) return;
    pending.add(path);
    void (api.get(path) as Promise<LpRead<unknown>>).then(result => {
      if (!result || !['ready', 'stale', 'unavailable'].includes(result.state)) throw new Error('Data API tidak lengkap');
      const prior = records.get(path);
      records.set(path, isApiReadPaused() && result.state === 'ready' ? { ...result, state: 'stale' } : result);
      if (!prior || prior.state !== result.state || prior.at !== result.at) schedulePaint();
    }).catch(() => {
      const prior = records.get(path);
      records.set(path, prior?.value ? { ...prior, state: 'stale' } : unavailable);
      schedulePaint();
    }).finally(() => {
      updated.set(path, Date.now());
      pending.delete(path);
      schedulePaint();
    });
  }

  function data(path: string): LpRecord {
    return lpRecord(records.get(path)?.value);
  }

  function wallets() {
    return [...new Map([...(registry?.wallets ?? []), ...publicWallets.values()].map(wallet => [wallet.address, wallet])).values()];
  }

  function loadRegistry() {
    void (api.get('/api/lp-center/wallets') as Promise<Registry>).then(result => {
      if (!Array.isArray(result?.wallets)) throw new Error('Daftar wallet tidak lengkap');
      registry = result;
      registryFailed = false;
      if (deepWallet && wallets().some(wallet => wallet.address === deepWallet)) selectedWallet = deepWallet;
      if (!wallets().some(wallet => wallet.address === selectedWallet)) selectedWallet = wallets()[0]?.address ?? '';
      refresh();
    }).catch(() => { registryFailed = true; }).finally(schedulePaint);
  }

  function loadPages(book: Book, status: Status, product: Protocol, force = false, pool?: string) {
    const count = pages.get(pageKey(book, status, product, pool)) ?? 1;
    for (let page = 1; page <= count; page++) read(groupsPath(book, status, product, pool, page), force);
  }

  function refresh(force = false) {
    if (!root.isConnected || !selectedWallet || tab === 'screening') return;
    if (tab === 'overview') {
      read(lookup('balances'), force);
      read(lookup('performance', { period }), force);
      read(lookup('closed-stats', { period }), force);
      read(lookup('chart', { period }), force);
      if (calendar) read(lookup('calendar', { month }), force);
      for (const product of lpProtocols) {
        loadPages('positions', 'open', product, force);
        loadPages('orders', 'open', product, force);
        loadPages('positions', 'closed', product, force);
      }
    } else if (tab === 'orders') {
      loadPages('orders', orderStatus, protocol, force);
    } else {
      loadPages('positions', 'closed', protocol, force);
    }
    for (const id of expanded) {
      const detail = poolDetails.get(id);
      if (detail && id.startsWith(selectedWallet + '|')) {
        loadPages(detail.book, detail.status, detail.protocol, force, detail.pool);
        if (detail.book === 'positions' && detail.protocol === 'dlmm-pro') read(lookup('pool', { protocol: detail.protocol, pool: detail.pool }), force);
        if (detail.book === 'positions' && detail.protocol === 'dlmm' && detail.status === 'open') read(lookup('range'), force);
      }
    }
    schedulePaint();
  }

  function money(value: unknown): string {
    if (isPrivat()) return '••••';
    const amount = lpNumber(value);
    if (amount === null || (currency === 'IDR' && !registry?.fx)) return 'N/A';
    const converted = currency === 'IDR' ? amount * registry!.fx!.rate : amount;
    return formatMoney[currency].format(converted) + (currency === 'SOL' ? ' SOL' : '');
  }

  function pnl(value: unknown): string {
    const text = money(value);
    const n = lpNumber(value);
    if (isPrivat() || n === null || text === 'N/A' || n === 0) return text;
    return '<span class="' + (n > 0 ? 'scan-positive' : 'scan-negative') + '">' + (n > 0 ? '+' : '') + text + '</span>';
  }

  function pct(value: unknown): string {
    const n = lpNumber(value);
    return isPrivat() ? '••••' : n === null ? notAvailable : `${percentage.format(n)}%`;
  }

  function frameStatus(path: string): string {
    const frame = records.get(path);
    if (!frame) return 'Memuat…';
    if (frame.state === 'unavailable') return notAvailable;
    if (frame.state === 'stale' || (frame.at && Date.now() - Date.parse(frame.at) > 180_000)) return `Data terakhir · ${date(frame.at)}`;
    return `Diperbarui ${date(frame.at)}`;
  }

  function stats(entries: Array<[string, string]>): string {
    return `<dl class="lp-center-stats">${entries.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  }

  function rangeView(range: ReturnType<typeof dlmmPriceRange> | ReturnType<typeof indexedPriceRange>, quote: string, orientation: string): string {
    if (!range) return `<p class="muted">Rentang harga ${notAvailable.toLowerCase()}.</p>`;
    const { active, lower, upper, direction, prices, lowerPct, upperPct } = range;
    const status = direction === 'inside' ? 'Dalam rentang' : direction === 'below' ? '← Harga di bawah rentang' : 'Harga di atas rentang →';
    return `<div class="dlmm-range-view ${orientation}"><div class="dlmm-range-meta"><span class="muted">${escHtml(quote)}</span><span class="range-chip ${direction === 'inside' ? 'in' : 'out'}">${status}</span></div>
      <div class="dlmm-range-track" aria-hidden="true" style="--lower:${lower}%;--upper:${upper}%;--active:${active}%"><span class="dlmm-range-fill"></span><span class="dlmm-range-marker"></span></div>
      <dl class="dlmm-range-prices">${prices.map((value, i) => `<div><dt>${['Minimum', 'Harga aktif', 'Maksimum'][i]}</dt><dd>${price(value)}</dd>${i === 1 ? '' : `<dd class="muted">${percentage.format(i === 0 ? lowerPct : upperPct)}%</dd>`}</div>`).join('')}</dl></div>`;
  }

  function positionCard(row: LpRecord, group: LpRecord, product: Protocol, closed: boolean): string {
    const pro = product === 'dlmm-pro';
    const address = row[pro ? 'position_address' : 'positionAddress'];
    const opened = row[pro ? 'created_at' : 'createdAt'];
    const ended = row[pro ? 'closed_at' : 'closedAt'];
    const snapshotAt = row[pro ? 'updated_at' : 'updatedAt'];
    const start = lpNumber(opened);
    const end = closed ? lpNumber(ended) : Date.now() / 1000;
    const age = start !== null && end !== null && end >= start ? `${Math.floor((end - start) / 86400)} hari` : notAvailable;
    const metrics = positionMetrics(row, pro, closed, unit());
    const rpc = records.get(lookup('range'));
    const chain = !closed && !pro && rpc?.state === 'ready' && Array.isArray(rpc.value)
      ? (rpc.value as DlmmPosition[]).find(item => item.position_address === address) : undefined;
    const pool = lpRecord(group.pool);
    const meta = typeof group.pool_address === 'string' && pro ? data(lookup('pool', { protocol: product, pool: group.pool_address })) : {};
    const current = lpNumber(pro ? meta.current_price ?? pool.pool_price : row.poolActivePrice);
    const x = String(group.tokenX ?? lpRecord(meta.token_x).symbol ?? 'Token X');
    const y = String(group.tokenY ?? lpRecord(meta.token_y).symbol ?? 'Token Y');
    const quote = `${y} per ${x}`;
    const currentRanges = lpRows(row[closed ? 'opening_ranges' : 'current_ranges']);
    const prices = pro ? currentRanges.map(item => [lpNumber(item.min_price), lpNumber(item.max_price)])
      : [[lpNumber(row.minPrice), lpNumber(row.maxPrice)]];
    const views = (inverse: boolean) => {
      const orientation = inverse ? 'inverse' : 'direct';
      const pair = inverse ? `${x} per ${y}` : quote;
      if (chain) return rangeView(dlmmPriceRange(chain, inverse), pair, orientation);
      const html = prices.map(([low, high]) => rangeView(low === null || high === null || current === null
        ? null : indexedPriceRange(low, high, current, inverse, pro), pair, '')).join('');
      return `<div class="dlmm-range-view ${orientation}">${html}</div>`;
    };
    const rangeId = `lp-quote-${escAttr(address)}`;
    const ranges = closed
      ? prices.filter(([low, high]) => low !== null && high !== null && low > 0 && high >= low)
        .map(([low, high]) => `<p class="muted">${pro ? 'Rentang saat pembukaan' : 'Rentang tercatat'} · ${price(low)} – ${price(high)} (${escHtml(quote)})</p>`).join('')
      : `<div class="lp-center-ranges"><input id="${rangeId}" type="checkbox" class="dlmm-range-reverse"><label for="${rangeId}">Balik pasangan</label>${views(false)}${views(true)}</div>`;
    return `<article class="lp-center-item" id="lp-position-${escAttr(address)}">
      <div class="between wrap"><strong>${escHtml(shorten(address))}</strong><span class="range-chip ${closed ? 'unknown' : 'in'}">${closed ? 'Ditutup' : 'Aktif'}</span></div>
      ${ranges || '<p class="muted">Snapshot rentang tidak tersedia.</p>'}
      ${stats([['Setoran', money(metrics.deposits)], ['Penarikan', money(metrics.withdrawals)], [pro ? 'Fee diklaim' : 'Fee/reward diklaim', money(metrics.claimed)],
        ...(closed ? [] : [['Nilai posisi', money(metrics.value)], ['Fee tersedia', money(metrics.available)]] as Array<[string, string]>),
        [closed ? 'PnL terealisasi' : 'PnL posisi', pnl(metrics.pnl)], ['ROI', pct(metrics.roi)], ['Usia posisi', age],
        ['Bentuk likuiditas saat ini', closed ? notAvailable : pro ? proDistributionShape(currentRanges, pool.tick_spacing) : distributionShape(chain)],
        ['Dibuka', date(opened)], [closed ? 'Ditutup' : 'Snapshot nilai', date(closed ? ended : snapshotAt)]])}
      ${metrics.reconciled === false ? '<p class="muted">Arus dana dan PnL sumber belum cocok.</p>' : ''}
      ${!closed && typeof address === 'string' && scannerAddress.test(address) ? `<button data-rule="position:${escAttr(address)}">Atur alert posisi</button>` : ''}
    </article>`;
  }

  function orderCard(row: LpRecord, closed: boolean, product: Protocol): string {
    const ask = typeof row.is_ask_side === 'boolean' ? row.is_ask_side : null;
    const fill = lpNumber(row.filled_pct);
    const deposit = closed ? (ask === null ? null : row[ask ? 'total_deposit_x' : 'total_deposit_y']) : row.input_amount;
    const maker = row[`total_${product === 'dlmm' ? 'bonus' : 'fee'}_${unit()}`];
    const orderPnl = lpNumber(row[`${closed ? 'realized' : 'unrealized'}_pnl_${unit()}`]);
    const check = closed ? cashflow(orderPnl, row[`total_deposit_${unit()}`], row[`total_withdrawal_${unit()}`], maker) : null;
    const amount = (value: unknown, token: unknown) => {
      const number = lpNumber(value);
      return isPrivat() ? '••••' : number === null ? notAvailable : `${priceFormat.format(number)} ${escHtml(token)}`;
    };
    const state = orderLifecycle(closed, fill);
    const statusCopy = state === 'FILLED_AWAITING_WITHDRAWAL' ? 'Terisi · menunggu penarikan'
      : state === 'PARTIAL' ? 'Terisi sebagian' : state === 'CANCELED' ? 'Dibatalkan'
      : state === 'CLOSED' ? 'Ditutup' : state === 'OPEN' ? 'Terbuka' : notAvailable;
    return `<details class="lp-center-item" data-panel="order-${escAttr(row.limit_order_address)}-${escAttr(row.opened_at_signature)}"><summary>
      <span><strong>${ask === null ? 'Order' : ask ? 'Jual' : 'Beli'} · ${escHtml(shorten(row.limit_order_address))}</strong><small>${statusCopy}</small></span><strong>${pct(fill)}</strong></summary>
      ${stats([['Target (Y/X)', `${price(row.lower_pool_price)} – ${price(row.upper_pool_price)}`],
        ['Setoran', amount(deposit, row.input_token)],
        [closed ? 'Input dikembalikan' : 'Sisa', amount(closed && ask !== null ? row[ask ? 'total_withdrawal_x' : 'total_withdrawal_y'] : row.total_unfilled_amount, row.input_token)],
        [closed ? 'Hasil diterima' : 'Estimasi hasil terisi', amount(closed ? row.received_output_amount : row.total_filled_amount, row.output_token)],
        ...(closed ? [] : [['Nilai escrow order', money(lpSum([row['total_filled_amount_' + unit()], row['total_unfilled_amount_' + unit()]]))]] as Array<[string, string]>),
        ['Fee maker', money(maker)], [closed ? 'PnL terealisasi' : 'PnL belum terealisasi', pnl(orderPnl)], ['Dibuka', date(row.opened_at)],
        ...(closed ? [['Ditutup', date(row.last_closed_at)]] as Array<[string, string]> : [])])}
      ${check?.matches === false ? '<p class="muted">Arus order dan PnL sumber belum cocok.</p>' : ''}
      ${!closed && typeof row.limit_order_address === 'string' && scannerAddress.test(row.limit_order_address) ?
        `<button data-rule="order:${escAttr(row.limit_order_address)}">Atur alert order</button>` : ''}
    </details>`;
  }

  function bookRows(book: Book, status: Status, product: Protocol, pool?: string) {
    const count = pages.get(pageKey(book, status, product, pool)) ?? 1;
    const field = book === 'orders' || product === 'dlmm-pro' ? 'data' : pool ? 'positions' : 'pools';
    const paths = Array.from({ length: count }, (_, index) => groupsPath(book, status, product, pool, index + 1));
    const latest = data(paths.at(-1)!);
    const total = lpNumber(latest.pages);
    const next = latest.hasNext === true || (total !== null && count < total);
    const incomplete = paths.some(path => records.get(path)?.state !== 'ready');
    return { rows: paths.flatMap(path => lpRows(data(path)[field])), next, incomplete, paths };
  }

  function more(book: Book, status: Status, product: Protocol, pool = ''): string {
    return `<button class="btn-ghost" data-more="${escAttr(pageKey(book, status, product, pool))}">Muat berikutnya</button>`;
  }

  function bookList(book: Book, status: Status, product: Protocol, preview = false): string {
    const list = bookRows(book, status, product);
    const rows = preview ? list.rows.slice(0, 2) : [...list.rows];
    const closed = status === 'closed';
    const targeted = !preview && detailPool && (tab === 'orders' ? book === 'orders' && status === orderStatus : book === 'positions' && !closed) &&
      expanded.has(pageKey(book, status, product, detailPool));
    if (targeted && !rows.some(group => (book === 'orders' ? lpRecord(group.pool).pool_address : group.poolAddress ?? group.pool_address) === detailPool)) {
      rows.unshift({ pool_address: detailPool, pool: { pool_address: detailPool } });
    }
    const seen = new Set<string>();
    const label = product === 'dlmm' ? 'DLMM' : 'DLMM Pro';
    return `<div class="lp-center-list"><small class="muted">${label} · ${frameStatus(list.paths[0])}</small>
      ${rows.map(group => {
        const meta = lpRecord(group.pool);
        const pool = book === 'orders' ? meta.pool_address : group.poolAddress ?? group.pool_address;
        if (typeof pool !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool) || seen.has(pool)) return '';
        seen.add(pool);
        const poolInfo = product === 'dlmm-pro' ? data(lookup('pool', { protocol: product, pool })) : {};
        const name = meta.pair_name ?? poolInfo.name ?? (group.tokenX && group.tokenY ? `${group.tokenX}/${group.tokenY}` : shorten(pool));
        const id = pageKey(book, status, product, pool);
        poolDetails.set(id, { book, status, protocol: product, pool });
        const isExpanded = expanded.has(id);
        const n = lpNumber(book === 'orders' ? group.total_orders : group.openPositionCount ?? group.positions_open ?? group.positions_total);
        const totalPnl = book === 'orders' ? group[`${closed ? 'realized' : 'unrealized'}_pnl_${unit()}`]
          : product === 'dlmm-pro' ? group[`pnl_${unit()}`] : unit() === 'sol' ? group.pnlSol : group.pnlUsd ?? group.pnl;
        const details = isExpanded ? bookRows(book, status, product, pool) : undefined;
        const items = new Map<string, LpRecord>();
        for (const item of details?.rows ?? []) {
          const key = book === 'orders' ? `${item.limit_order_address}:${item.opened_at_signature ?? item.opened_at ?? ''}`
            : String(item.positionAddress ?? item.position_address);
          items.set(key, item);
        }
        const cohorts = new Map<string, LpRecord[]>();
        if (book === 'orders') for (const row of items.values()) {
          const key = String(row.opened_at_signature || row.limit_order_address);
          const cohort = cohorts.get(key) ?? [];
          cohort.push(row);
          cohorts.set(key, cohort);
        }
        return `<details class="card lp-center-pool" data-panel="${escAttr(id)}" ${isExpanded ? 'open' : ''}><summary>
          <span><strong>${escHtml(name)}</strong><small>${n === null ? '' : `${n} ${book === 'orders' ? 'order' : 'posisi'}`}${closed && (group.last_closed_at ?? group.lastClosedAt ?? group.last_activity_at) ? ` · ${date(group.last_closed_at ?? group.lastClosedAt ?? group.last_activity_at)}` : ''}</small></span>
          <span><strong>${pnl(totalPnl)}</strong><small>PnL pool</small>${closed ? '' : `<small>${book === 'orders' ? 'Escrow' : 'Nilai posisi'} · ${money(book === 'orders' ? group['total_current_value_' + unit()] : group[unit() === 'usd' ? 'balances' : product === 'dlmm' ? 'balancesSol' : 'balances_sol'])}</small>`}</span>${icons.chevronRight}</summary>
          ${details ? `<div class="lp-center-detail">
            <small class="muted">${frameStatus(details.paths[0])}${details.incomplete && items.size ? ' · Daftar sebagian' : ''}</small>
            ${book === 'orders' ? [...cohorts].map(([key, cohort]) => `<section class="lp-center-cohort">
              <h3>Sesi ${escHtml(shorten(key))} · ${date(cohort[0].opened_at)}</h3>
              ${cohort.map(row => orderCard(row, closed, product)).join('')}</section>`).join('')
              : [...items.values()].map(row => positionCard(row, group, product, closed)).join('')}
            ${details.next ? more(book, status, product, pool) : ''}${appLink(pool, product)}
          </div>` : ''}
        </details>`;
      }).join('')}
      ${!rows.length && !list.incomplete ? '<p class="card empty">Belum ada data untuk pilihan ini.</p>' : ''}
      ${!preview && list.next ? more(book, status, product) : ''}
    </div>`;
  }

  function chart(path: string): string {
    if (isPrivat()) return '<p class="muted">Grafik disembunyikan.</p>';
    const points = lpRows(data(path).data_points).map(point => chartPnl(point, unit(), true));
    if (!points.length || !points.every((n): n is number => n !== null))
      return `<p class="muted">${records.has(path) ? 'Grafik tidak tersedia.' : 'Memuat grafik…'}</p>`;
    const low = Math.min(0, ...points), high = Math.max(0, ...points);
    const y = (n: number) => high === low ? 48 : 88 - (n - low) / (high - low) * 80;
    const coords = [0, ...points].map((n, i) => `${2 + i / points.length * 296},${y(n)}`).join(' ');
    return `<svg class="lp-center-chart" viewBox="0 0 300 96" preserveAspectRatio="none" role="img" aria-label="PnL terealisasi kumulatif, akhir ${escAttr(money(points.at(-1)))}">
      <path class="lp-center-axis" d="M0 ${y(0)}H300"/><polyline points="${coords}" vector-effect="non-scaling-stroke"/></svg>`;
  }

  function calendarView(): string {
    const path = lookup('calendar', { month });
    const rows = lpRows(data(path).data_points);
    const days = new Map(rows.map(row => [String(row.date_time).slice(0, 10), row]));
    const [year, mon] = month.split('-').map(Number);
    const start = (new Date(Date.UTC(year, mon - 1, 1)).getUTCDay() + 6) % 7;
    const count = new Date(Date.UTC(year, mon, 0)).getUTCDate();
    return `<section class="card lp-center-calendar" aria-label="Kalender PnL WITA">
      <div class="between"><button data-month="-1" aria-label="Bulan sebelumnya">${icons.chevronLeft}</button><strong>${escHtml(month)} · WITA</strong><button data-month="1" aria-label="Bulan berikutnya">${icons.chevronRight}</button></div>
      <small class="muted">${frameStatus(path)}</small>
      <div class="lp-calendar-grid">${['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map(day => `<strong>${day}</strong>`).join('')}
      ${'<span></span>'.repeat(start)}
      ${Array.from({ length: count }, (_, i) => {
        const day = i + 1;
        const point = days.get(`${month}-${String(day).padStart(2, '0')}`);
        const amount = point ? chartPnl(point, unit()) : null;
        const formatted = amount === null ? '—' : money(amount);
        return `<span class="${!isPrivat() && amount !== null ? amount > 0 ? 'pos' : amount < 0 ? 'neg' : '' : ''}" title="${escAttr(formatted)}"><b>${day}</b><small>${formatted}</small></span>`;
      }).join('')}</div>
    </section>`;
  }

  function overview(): string {
    const balances = lookup('balances');
    const performance = lookup('performance', { period });
    const chartPath = lookup('chart', { period });
    const closedPath = lookup('closed-stats', { period });
    const closed = data(closedPath);
    const realizedDetails = lpRecord(closed[unit()]);
    const winRate = closed.complete === true ? closedWinRate([realizedDetails.wins], [realizedDetails.closed]) : null;
    const values = lpOverview(data(balances), data(performance), unit(), realizedDetails.orderDeposit);
    const chartLast = lpRows(data(chartPath).data_points).at(-1);
    const chartEnd = chartLast ? chartPnl(chartLast, unit(), true) : null;
    const chartDiffers = chartEnd !== null && values.realized !== null && Math.abs(chartEnd - values.realized) > (unit() === 'usd' ? 0.01 : 0.00001);
    const audited = lpNumber(realizedDetails.realized);
    const auditDiffers = audited !== null && values.realized !== null && Math.abs(audited - values.realized) > (unit() === 'usd' ? 0.01 : 0.00001);
    const fx = registry?.fx;
    const status = records.get(performance)?.state;
    return `<section class="card lp-center-hero">
      <div class="between"><h2>Total PnL</h2><div class="row">
        <button class="btn-ghost lp-icon" data-privacy aria-label="Sembunyikan saldo" aria-pressed="${isPrivat()}">${isPrivat() ? icons.eyeOff : icons.eye}</button>
        <select data-currency aria-label="Mata uang">${['USD', 'SOL', 'IDR'].map(value => `<option ${value === currency ? 'selected' : ''}>${value}</option>`).join('')}</select></div></div>
      <strong class="big-num">${pnl(values.total)}</strong>
      ${stats([['Terealisasi dalam periode', pnl(values.realized)], ['Belum terealisasi · saat ini', pnl(values.unrealized)],
        ['ROI periode + posisi aktif', pct(values.roi)], ['Win rate posisi/order ditutup', pct(winRate)]])}
      <div class="lp-center-controls" aria-label="Periode PnL">${lpPeriods.map((value, index) => `<button data-period="${value}" aria-pressed="${value === period}">${periods[index]}</button>`).join('')}</div>
      <small class="muted">${frameStatus(performance)} · DLMM dan DLMM Pro · PnL sebelum biaya jaringan dan sewa akun.</small>
      ${status && values.total === null ? '<p class="muted">Nilai PnL belum lengkap.</p>' : ''}
      ${closed.complete === false ? '<small class="muted">Riwayat penutupan belum cukup untuk memverifikasi win rate.</small>'
        : records.get(closedPath)?.state === 'stale' ? `<small class="muted">Win rate · ${frameStatus(closedPath)}</small>` : ''}
      ${auditDiffers ? '<small class="muted">Rincian penutupan dan total PnL Meteora belum cocok.</small>' : ''}
      <h3>PnL terealisasi kumulatif</h3>${chart(chartPath)}<small class="muted">${frameStatus(chartPath)} · WITA</small>
      ${chartDiffers ? '<small class="muted">Grafik mengikuti batas hari kalender WITA. Total periode mengikuti jendela berjalan Meteora.</small>' : ''}
    </section>
    <div class="lp-center-metrics">${[['Saldo spot wallet', values.wallet], ['Nilai posisi LP', values.value], ['Fee tersedia', values.fees], ['Escrow limit order', values.escrow], ['Menunggu penarikan · bagian escrow', values.pendingWithdrawal]].map(([label, value]) =>
      `<section class="card"><span class="muted">${label}</span><strong>${money(value)}</strong></section>`).join('')}</div>
    <p class="muted lp-center-sync">${frameStatus(balances)} · Saldo saat ini
      ${currency === 'IDR' ? ` · Kurs USD/IDR ${fx ? date(fx.at) : notAvailable}` : currency === 'SOL' ? ' · Valuasi SOL dari Meteora pada waktu peristiwa/snapshot' : ''}</p>
    <button class="card lp-center-calendar-button" data-calendar aria-expanded="${calendar}">${icons.calendar} Kalender PnL <span>WITA</span>${icons.chevronRight}</button>
    ${calendar ? calendarView() : ''}
    <section class="lp-center-section"><h2>Posisi LP aktif</h2>${lpProtocols.map(product => bookList('positions', 'open', product)).join('')}</section>
    <section class="lp-center-section"><div class="between"><h2>Limit order aktif</h2><button data-tab="orders">Lihat semua</button></div>${lpProtocols.map(product => bookList('orders', 'open', product, true)).join('')}</section>
    <section class="lp-center-section"><div class="between"><h2>Posisi ditutup</h2><button data-tab="history">Lihat riwayat</button></div>${lpProtocols.map(product => bookList('positions', 'closed', product, true)).join('')}</section>`;
  }

  function paint() {
    const options = wallets();
    const walletOptions = options.map(wallet => `<option value="${escAttr(wallet.address)}" ${wallet.address === selectedWallet ? 'selected' : ''}>${escHtml(wallet.label || shorten(wallet.address))}</option>`).join('');
    const body = tab === 'screening' ? '<div data-screening-root></div>'
      : tab === 'overview' ? overview()
        : `<section class="lp-center-section"><h2>${tab === 'orders' ? 'Limit Order' : 'Riwayat posisi LP'}</h2>
          <div class="lp-center-controls" aria-label="Protokol">${lpProtocols.map(value => `<button data-protocol="${value}" aria-pressed="${value === protocol}">${value === 'dlmm' ? 'DLMM' : 'DLMM Pro'}</button>`).join('')}</div>
          ${tab === 'orders' ? `<div class="lp-center-controls" aria-label="Status order"><button data-status="open" aria-pressed="${orderStatus === 'open'}">Terbuka</button><button data-status="closed" aria-pressed="${orderStatus === 'closed'}">Ditutup</button></div>`
            : '<p class="muted">Riwayat DLMM klasik mencakup 365 hari terakhir.</p>'}
          ${tab === 'orders' ? bookList('orders', orderStatus, protocol) : bookList('positions', 'closed', protocol)}</section>`;
    patchContent(root, `<header class="lp-center-header">
        <a class="btn-ghost lp-icon" href="#/portofolio" aria-label="Kembali ke Portofolio">${icons.chevronLeft}</a>
        <div class="lp-center-brand"><img src="/icon.svg?v=2" alt="FinTrack" width="32" height="32"><h1>LP Center</h1></div>
        <button class="btn-ghost lp-icon" data-alert-center aria-label="Notifikasi">${icons.bell}</button>
      </header>
      ${tab === 'screening' ? '' : `<div class="lp-center-wallet">
        <select id="lp-wallet-${escAttr(options.map(wallet => wallet.address).join('-'))}" data-wallet aria-label="Wallet Solana">${walletOptions || '<option value="">Pilih wallet Solana</option>'}</select>
        <button class="btn-ghost lp-icon" data-refresh aria-label="Segarkan data" ${!selectedWallet ? 'disabled' : ''}>${icons.refresh}</button>
        <button class="btn-ghost lp-icon" data-theme-toggle aria-label="Mode gelap/terang" aria-pressed="${getTheme() === 'dark'}">${getTheme() === 'dark' ? icons.sun : icons.moon}</button>
        ${selectedWallet ? `<button data-rule="wallet:${escAttr(selectedWallet)}" aria-label="Atur alert wallet">Alert</button>` : ''}
      </div>
      <details class="lp-center-track" data-panel="track-wallet"><summary>Pantau alamat publik</summary>
        <form data-track><label for="lp-wallet-input">Alamat Solana</label><div class="lp-center-wallet">
          <input id="lp-wallet-input" name="address" autocomplete="off" spellcheck="false" required maxlength="44" placeholder="Alamat wallet">
          <button class="btn-primary">Pantau</button></div>
          ${message ? `<p role="status">${escHtml(message)}</p>` : ''}</form></details>
      ${registryFailed ? '<p class="muted" role="status">Daftar wallet tersimpan belum tersedia.</p>' : ''}`}
      <div class="lp-center-body" id="lp-center-body-${tab}">${selectedWallet || tab === 'screening' ? body
        : '<div class="card empty">Pilih wallet tersimpan atau pantau alamat publik Solana.</div>'}</div>
      <nav class="lp-center-nav" aria-label="Navigasi LP Center">${tabs.map(([key, label, icon]) =>
        `<button data-tab="${key}" ${key === tab ? 'aria-current="page"' : ''}>${icon}<span>${label}</span></button>`).join('')}</nav>`);
    const select = root.querySelector<HTMLSelectElement>('[data-wallet]');
    if (select && select.value !== selectedWallet) select.value = selectedWallet;
    const scan = root.querySelector<HTMLElement>('[data-screening-root]');
    if (scan && !scan.childElementCount) {
      mountScreening(scan, deepPool, deepFrame, registry?.wallets.some(wallet => wallet.address === selectedWallet) ? selectedWallet : undefined);
      deepPool = '';
    } else if (scan && deepPool) {
      openPool(deepPool, 'Detail pool', scannerFrames.find(value => value === deepFrame) ?? '1h');
      deepPool = '';
    }
    if (deepItem) {
      const position = document.getElementById('lp-position-' + deepItem);
      const order = [...root.querySelectorAll<HTMLDetailsElement>('details[data-panel^="order-"]')]
        .find(el => el.dataset.panel?.startsWith('order-' + deepItem + '-'));
      if (position || order) {
        if (order) order.open = true;
        (position ?? order)?.scrollIntoView({ block: 'center' });
        deepItem = '';
      }
    }
  }

  function readLocation() {
    if (openedHash === location.hash) return;
    openedHash = location.hash;
    const params = new URLSearchParams(location.hash.split('?')[1]);
    const readAddress = (key: string) => {
      const value = params.get(key) ?? '';
      return scannerAddress.test(value) ? value : '';
    };
    deepPool = readAddress('pool');
    deepFrame = params.get('timeframe') ?? '';
    deepItem = readAddress('item');
    deepWallet = readAddress('wallet');
    detailPool = readAddress('walletPool');
    if (deepPool) tab = 'screening';
    else if (deepWallet && detailPool) {
      selectedWallet = deepWallet;
      const product: Protocol = params.get('product') === 'dlmm-pro' ? 'dlmm-pro' : 'dlmm';
      protocol = product;
      tab = params.get('tab') === 'orders' ? 'orders' : 'overview';
      orderStatus = params.get('status') === 'closed' ? 'closed' : 'open';
      const book = tab === 'orders' ? 'orders' : 'positions';
      const status = book === 'orders' ? orderStatus : 'open';
      const key = pageKey(book, status, product, detailPool);
      expanded.add(key);
      poolDetails.set(key, { book, status, protocol: product, pool: detailPool });
      refresh();
    }
    if (params.get('alerts')) openAlerts(readLocation);
    schedulePaint();
  }

  root.addEventListener('change', event => {
    const target = event.target as HTMLSelectElement;
    if (target.matches('[data-wallet]')) {
      selectedWallet = target.value;
      refresh();
    } else if (target.matches('[data-currency]')) {
      currency = target.value as Currency;
    }
    schedulePaint();
  });
  root.addEventListener('submit', event => {
    const form = event.target as HTMLFormElement;
    if (!form.matches('[data-track]')) return;
    event.preventDefault();
    const address = String(new FormData(form).get('address')).trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
      message = 'Masukkan alamat Solana yang valid.';
      schedulePaint();
      return;
    }
    const path = '/api/lp-center?' + new URLSearchParams({ resource: 'balances', wallet: address });
    void (api.get(path) as Promise<LpRead<unknown>>).then(result => {
      if (!root.isConnected) return;
      if (!wallets().some(wallet => wallet.address === address)) publicWallets.set(address, { address, label: shorten(address) });
      selectedWallet = address;
      records.set(path, result);
      updated.set(path, Date.now());
      message = 'Wallet publik dipilih.';
      form.reset();
      refresh();
    }).catch(error => { message = error.status === 400 ? 'Masukkan alamat Solana yang valid.' : 'Wallet belum bisa dimuat. Coba lagi.'; }).finally(schedulePaint);
  });
  root.addEventListener('toggle', event => {
    const details = event.target as HTMLDetailsElement;
    const id = details.dataset?.panel;
    const pool = id ? poolDetails.get(id) : undefined;
    if (!id || !pool || !details.isConnected || expanded.has(id) === details.open) return;
    if (details.open) {
      expanded.add(id);
      if (pool.book === 'positions' && pool.status === 'open' && pool.protocol === 'dlmm') read(lookup('range'));
      if (pool.book === 'positions' && pool.protocol === 'dlmm-pro') read(lookup('pool', { protocol: pool.protocol, pool: pool.pool }));
      loadPages(pool.book, pool.status, pool.protocol, false, pool.pool);
    } else expanded.delete(id);
    schedulePaint();
  }, true);
  root.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    const choice = button.dataset;
    if (choice.alertCenter !== undefined) openAlerts(readLocation);
    else if (choice.rule) openAlertSettings(choice.rule);
    else if (choice.tab && choice.tab !== tab) {
      tab = choice.tab as Tab;
      if (tab === 'orders') orderStatus = 'open';
      refresh();
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (choice.period) { period = choice.period; refresh(); }
    else if (choice.protocol) { protocol = choice.protocol as Protocol; refresh(); }
    else if (choice.status) { orderStatus = choice.status as Status; refresh(); }
    else if (choice.refresh !== undefined) { loadRegistry(); refresh(true); }
    else if (choice.privacy !== undefined) togglePrivat();
    else if (choice.themeToggle !== undefined) toggleTheme();
    else if (choice.calendar !== undefined) { calendar = !calendar; refresh(); }
    else if (choice.month) {
      const [year, mon] = month.split('-').map(Number);
      month = new Date(Date.UTC(year, mon - 1 + Number(choice.month), 1, 12)).toISOString().slice(0, 7);
      refresh();
    } else if (choice.more) {
      const [, book, status, product, pool] = choice.more.split('|');
      pages.set(choice.more, (pages.get(choice.more) ?? 1) + 1);
      loadPages(book as Book, status as Status, product as Protocol, false, pool || undefined);
    }
    schedulePaint();
  });
  const timer = window.setInterval(() => {
    if (!root.isConnected) window.clearInterval(timer);
    else if (!document.hidden) refresh();
  }, 60_000);
  activeCenter = { root, refresh, location: readLocation };
  readLocation();
  paint();
  loadRegistry();
}
