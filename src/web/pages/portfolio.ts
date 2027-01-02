import { animate } from 'motion/mini';
import { api } from '../lib/api.js';
import { postFinance } from '../lib/financeRequests.js';
import { patchContent, renderContent } from '../lib/patchContent.js';
import { isScrollActive } from '../lib/scrollActivity.js';
import { formatIdr, formatPct, formatUsd, fmtTransactionDate, timeAgo, valuationNotice, formatKnownValuation } from '../lib/format.js';
import { readDecimal, readNumber } from '../lib/numericInput.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { coinAvatar } from '../lib/coinIcons.js';
import { icons } from '../components/icons.js';
import { wealthTrendCard } from '../lib/trend.js';
import { bindTrendHover } from '../components/trendline.js';
import { donut } from '../components/donut.js';
import { occurredAtField, openModal, readOccurredAt, type TxAccountRef } from '../components/modal.js';
import { invalidateTxCache } from './transactions.js';
import { isDesktop, isPrivat, togglePrivat } from '../lib/state.js';
import { chainBadge, chainLabel, walletChip, walletUrl } from '../lib/chains.js';
import type { DlmmWalletSnapshot } from '../../shared/meteoraDlmm.js';
import { dlmmPriceRange } from '../lib/dlmmPriceRange.js';

let filter = 'Semua';
let portfolioRenderId = 0;
let positionTab: 'assets' | 'lp' | 'orders' = 'assets';
let lpSort: { key: 'tvl' | 'fees' | 'pool'; dir: 1 | -1 } = { key: 'tvl', dir: -1 };
let assetSort: { key: 'nama' | 'nilai'; dir: 1 | -1 } = { key: 'nilai', dir: -1 };
/** Cache harga beli wallet (dari /api/portfolio) untuk modal cost basis. */
let data_costCache: Record<string, number> = {};
/** Snapshot aset manual terakhir — dipakai untuk prefill form Ubah Aset. */
let data_assets: AssetV[] = [];
/** Snapshot token wallet terakhir — dipakai untuk modal detail aset. */
let data_wallets: WalletTokenV[] = [];
/** Snapshot limit order terakhir — dipakai untuk popup rincian per wallet. */
let data_defi: DefiV[] = [];

const show = (n: number | null) => (isPrivat() ? '••••••' : n === null ? '—' : formatIdr(n));

/** Chip wallet yang bisa diklik → detail onchain (tab baru). */
function walletChips(labels: string[], addrs?: Array<string | undefined>): string {
  return labels
    .map((l, i) => {
      const a = addrs?.[i];
      return walletChip(l || 'Wallet', a ? walletUrl(a) : null);
    })
    .join('');
}

/** P/L per baris (tabel desktop): Mode Privat menyembunyikan nominal & persen,
 * belum ada harga beli = "—". */
function plCell(plIdr: number | null, plPercent: number | null): string {
  if (isPrivat()) return '<span class="muted">•••</span>';
  if (plIdr === null || plPercent === null) return '<span class="muted">—</span>';
  return `<strong class="${plIdr >= 0 ? 'pos' : 'neg'}">${formatIdr(plIdr)}</strong><div class="muted">${formatPct(plPercent)}</div>`;
}

/** P/L per baris (kartu mobile) — aturan yang sama dengan plCell. */
function plStat(plIdr: number | null, plPercent: number | null): string {
  if (isPrivat()) return '<span class="muted">•••</span>';
  if (plIdr === null || plPercent === null) return '<span class="muted">—</span>';
  return `<strong class="${plIdr >= 0 ? 'pos' : 'neg'}">${formatIdr(plIdr)}</strong><div class="muted">${formatPct(plPercent)}</div>`;
}

/** Satu sumber warna/urutan/label per jenis — dipakai donut & bar profil risiko. */
const TYPE_META: Array<[type: string, label: string, color: string]> = [
  ['crypto', 'Crypto', '#218776'],
  ['saham', 'Saham', '#7396ba'],
  ['reksadana', 'Reksadana', '#c9ad6e'],
];
const typeLabel = (t: string): string => TYPE_META.find(([k]) => k === t)?.[1] ?? t;

interface AssetV {
  symbol: string; type: string; name: string; qty: string;
  avg_buy_price_idr: number; current_price_idr: number | null;
  total_cost_idr?: number | null;
  price_mode?: 'stream' | 'periodic';
  current_value_idr: number | null; current_price_usd: number | null;
  current_value_usd: number | null; cost_idr: number;
  pl_idr: number | null; pl_percent: number | null;
  price_source: string | null; price_fetched_at: string | null; is_stale: boolean;
  price_date?: string | null; daily_pl_idr?: number | null;
  daily_pl_percent?: number | null; daily_base_date?: string | null;
  chain: string | null;
  mint?: string | null;
  icon?: string | null;
  source: 'manual';
}

function dailyPl(a: AssetV): string {
  if (a.type === 'crypto') return '';
  const dateLabel = (day: string) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  const period = a.price_date ? `${dateLabel(a.price_date)}<br>vs ${a.daily_base_date ? dateLabel(a.daily_base_date) : '—'}` : 'Menunggu harga';
  return `<div class="muted" style="margin-top:6px">P/L harian</div>${plCell(a.daily_pl_idr ?? null, a.daily_pl_percent ?? null)}<div class="muted">${period}</div>`;
}

function assetPrice(a: AssetV): string {
  if (a.current_price_idr === null) return '—';
  if (isPrivat()) return '••••••';
  return a.type === 'reksadana' ? new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(a.current_price_idr) : show(a.current_price_idr);
}

interface WalletTokenV {
  price_mode?: 'stream' | 'periodic' | 'mixed';
  asset_key?: string;
  source: 'wallet'; type: 'crypto'; symbol: string; name: string; amount: string;
  price_usd: number | null; value_usd: number | null;
  price_idr: number | null; value_idr: number | null;
  cost_idr: number | null; pl_idr: number | null; pl_percent: number | null;
  has_cost: boolean; chains: string[]; wallets: string[];
  wallet_addrs?: string[];
  mint?: string | null;
  icon?: string | null;
}

function cryptoFeed(mode: 'stream' | 'periodic' | 'mixed' | undefined): string {
  const content = mode === 'stream'
    ? '<span class="range-chip in" title="Streaming harga spot Binance; acuan pasangan USDT">Live Binance · USDT</span>'
    : `<span class="wallet-chip">${mode === 'mixed' ? 'Sebagian live' : 'Harga berkala'}</span>`;
  return `<span data-live-feed>${content}</span>`;
}

export interface PortfolioFrame {
  valuation_coverage?: import('../../shared/valuation.js').ValuationCoverage;
  assets: AssetV[]; wallet_tokens: WalletTokenV[];
  total_value_idr: number; floating_pl_idr: number; by_type: Record<string, number>;
  lp_value_idr?: number; wallet_defi?: DefiV[];
}

/** Patch numeric cells only: streaming must not refetch or replace an interactive page. */
export function applyLivePortfolio(el: HTMLElement, frame: PortfolioFrame): void {
  data_assets = frame.assets;
  data_wallets = frame.wallet_tokens;
  const notice = valuationNotice(frame.valuation_coverage);
  const total = (value: number) => isPrivat() ? '••••••' : formatKnownValuation(value, Boolean(notice));
  el.querySelector('.portfolio-workspace')?.toggleAttribute('data-partial-valuation', Boolean(notice));
  const status = el.querySelector<HTMLElement>('[data-portfolio-coverage]');
  if (status) { status.textContent = notice; status.hidden = !notice; }
  const text = (selector: string, value: string) => el.querySelectorAll(selector).forEach((node) => { node.textContent = value; });
  text('[data-live-total]', total(frame.total_value_idr));
  text('[data-live-crypto]', total(frame.by_type.crypto ?? 0));
  text('[data-live-direct]', total(frame.assets.filter((a) => a.type === 'crypto').reduce((s, a) => s + (a.current_value_idr ?? 0), 0)
    + frame.wallet_tokens.reduce((s, a) => s + (a.value_idr ?? 0), 0)));
  if (frame.lp_value_idr !== undefined) text('[data-live-lp-total]', total(frame.lp_value_idr));
  if (frame.wallet_defi) text('[data-live-defi-total]', total(frame.wallet_defi.reduce((s, d) => s + (d.value_idr ?? 0), 0)));
  const pill = el.querySelector('[data-live-total-pl]');
  if (pill) { pill.textContent = `P/L ${notice ? 'terhitung' : 'all-time'} ${total(frame.floating_pl_idr)}`; pill.className = notice ? 'pill muted' : `pill ${frame.floating_pl_idr >= 0 ? 'up' : 'down'}`; }
  let subtotal = 0, subtotalUsd = 0;
  el.querySelectorAll<HTMLElement>('[data-edit], [data-cost]').forEach((row) => {
    const a = row.dataset.edit ? frame.assets.find((a) => a.symbol === row.dataset.edit) : undefined;
    const w = row.dataset.cost ? frame.wallet_tokens.find((w) => (w.asset_key ?? w.symbol) === row.dataset.cost) : undefined;
    if (!a && !w) return;
    subtotal += a?.current_value_idr ?? w?.value_idr ?? 0;
    subtotalUsd += a?.current_value_usd ?? w?.value_usd ?? 0;
    if (a && a.type !== 'crypto') return;
    const desktop = row.tagName === 'TR';
    const set = (selector: string, html: string) => { const node = row.querySelector(selector); if (node) patchContent(node, html); };
    const price = a ? assetPrice(a) : w!.price_idr !== null ? show(w!.price_idr) : '—';
    const usd = isPrivat() ? null : a?.current_price_usd ?? w?.price_usd ?? null;
    const value = a?.current_value_idr ?? w?.value_idr ?? null;
    const valueUsd = isPrivat() ? null : a?.current_value_usd ?? w?.value_usd ?? null;
    set('[data-live-price]', desktop ? price + (usd !== null ? `<div class="muted">${formatUsd(usd)}</div>` : '')
      : `${escHtml(a?.qty ?? w!.amount)} × ${price}${usdNote(usd, true)}`);
    set('[data-live-value]', `${desktop ? '' : '<span class="eyebrow">Nilai</span>'}<strong>${value !== null ? show(value) : '—'}</strong>${usdNote(valueUsd, true)}`);
    set('[data-live-pl]', `${desktop ? '' : '<span class="eyebrow">P/L</span>'}${plCell(a?.pl_idr ?? w?.pl_idr ?? null, a?.pl_percent ?? w?.pl_percent ?? null)}`);
    set('[data-live-feed]', cryptoFeed(a?.price_mode ?? w?.price_mode).replace(/^<span data-live-feed>|<\/span>$/g, ''));
  });
  text('[data-live-subtotal]', total(subtotal));
  text('[data-live-subusd]', isPrivat() ? '•••' : formatKnownValuation(subtotalUsd, Boolean(notice), formatUsd));
}

interface DefiV {
  source: 'wallet'; type: 'crypto'; symbol: string; name: string; amount: string;
  price_usd: number | null; value_usd: number | null;
  price_idr: number | null; value_idr: number | null;
  output_symbol: string | null; order_side?: 'input' | 'output'; filled_pct: number | null; protocol: string;
  chains: string[]; wallets: string[];
  breakdown: Array<{
    wallet: string; address: string; amount: string; value_usd: number | null;
    value_idr: number | null; filled_pct: number | null;
  }>;
}

function usdNote(v: number | null, isCrypto: boolean): string {
  if (!isCrypto || v === null) return '';
  return ` <span class="muted">(${formatUsd(v)})</span>`;
}

export async function renderPortfolio(el: HTMLElement, background = false): Promise<void> {
  const routeHash = location.hash;
  const renderId = ++portfolioRenderId;
  // Tanpa kedip: skeleton hanya saat pertama (konten lama dipertahankan saat refresh SSE).
  if (!el.innerHTML.trim()) el.innerHTML = `<div class="card"><div class="skeleton"></div><div class="skeleton"></div></div>`;
  const data = (await api.get(`/api/portfolio`)) as PortfolioFrame & {
    cost_basis: Record<string, number>; hidden_tokens: number; total_cost_idr: number;
    diversification_score: number; diversification_label: string; lp_fees_idr: number;
  };
  const coverageNotice = valuationNotice(data.valuation_coverage);
  const total = (value: number) => isPrivat() ? '••••••' : formatKnownValuation(value, Boolean(coverageNotice));
  const lpValue = data.lp_value_idr ?? 0;
  const lpFees = data.lp_fees_idr ?? 0;
  data_costCache = data.cost_basis ?? {};
  const wallets = data.wallet_tokens ?? [];
  data_wallets = wallets;
  const manuals = data.assets;
  data_assets = manuals;
  const defiList = data.wallet_defi ?? [];
  const defiTotalIdr = defiList.reduce((s, d) => s + (d.value_idr ?? 0), 0);
  const defiTotalUsd = defiList.reduce((s, d) => s + (d.value_usd ?? 0), 0);
  const cryptoDirectValue = manuals.filter((a) => a.type === 'crypto').reduce((s, a) => s + (a.current_value_idr ?? 0), 0)
    + wallets.reduce((s, w) => s + (w.value_idr ?? 0), 0);
  // Baris terpadu Daftar Aset: manual (bisa edit) + wallet (read-only).
  // Filter harga dan nilai minimum berlaku untuk token wallet.
  const combined = (t: string) => [
    ...manuals.filter((a) => t === 'Semua' || a.type === t.toLowerCase()).map((a) => ({ k: 'm' as const, a })),
    ...(t === 'Semua' || t === 'Crypto' ? wallets.map((w) => ({ k: 'w' as const, w })) : []),
  ];
  const counts = (t: string) => combined(t).length;
  const shown = combined(filter);
  // Ringkasan dan grafik memakai total backend, termasuk LP dan limit order.
  // Filter hanya mengubah rincian; tidak menghitung ulang total dari token saja.
  const valOf = (r: { k: 'm'; a: AssetV } | { k: 'w'; w: WalletTokenV }): number =>
    r.k === 'm' ? (r.a.current_value_idr ?? 0) : (r.w.value_idr ?? 0);
  const byTypeVal = (t: string) => data.by_type[t] ?? 0;
  const tv = data.total_value_idr || 1;
  const riskRows: Array<[string, string, number, string]> = [
    ['Tinggi', 'Crypto', byTypeVal('crypto'), '#e5484d'],
    ['Moderat', 'Saham', byTypeVal('saham'), '#f59e0b'],
    ['Rendah', 'Reksadana', byTypeVal('reksadana'), '#0e9f6e'],
  ];

  const summaryCard = `
    <div class="card portfolio-summary">
      <div class="between"><span class="eyebrow">Total investasi</span></div>
      <div class="big-num" data-live-total>${total(data.total_value_idr)}</div>
      <span data-live-total-pl class="pill ${coverageNotice ? 'muted' : data.floating_pl_idr >= 0 ? 'up' : 'down'}">P/L ${coverageNotice ? 'terhitung' : 'all-time'} ${total(data.floating_pl_idr)}</span>
      <div class="muted portfolio-coverage" data-portfolio-coverage role="status"${coverageNotice ? '' : ' hidden'}>${escHtml(coverageNotice)}</div>
      <div class="crypto-breakdown" aria-label="Rincian aset kripto">
        <div class="between"><strong>Total aset kripto</strong><strong data-live-crypto>${total(byTypeVal('crypto'))}</strong></div>
        <div class="between muted"><span>Token &amp; staking</span><span data-live-direct>${total(cryptoDirectValue)}</span></div>
        <div class="between muted"><span>LP (termasuk fees)</span><span data-live-lp-total>${total(lpValue)}</span></div>
        <div class="between muted"><span>Limit order &amp; DeFi</span><span data-live-defi-total>${total(defiTotalIdr)}</span></div>
        ${lpFees > 0 ? `<div class="muted" style="font-size:11px">Fees LP ${show(lpFees)} sudah termasuk, tidak ditambahkan lagi.</div>` : ''}
      </div>
      <details class="risk-disclosure" data-panel="risk" data-valuation-complete><summary>Alokasi profil risiko <span aria-hidden="true">⌄</span></summary><div class="risk-body">
        ${isPrivat() ? '' : `<div class="alloc-bar" style="background:var(--border)">${riskRows.map(([, , v, c]) => `<span style="width:${((v / tv) * 100).toFixed(1)}%;background:${c}"></span>`).join('')}</div>`}
        ${riskRows.map(([risk, label, v, c]) => `<div class="row muted" style="justify-content:space-between;font-size:12.5px"><span><span style="display:inline-block;width:9px;height:9px;border-radius:3px;background:${c};margin-right:6px"></span>${risk} (${label})</span><strong>${isPrivat() ? '•••' : formatIdr(v)}</strong></div>`).join('')}
      </div></details>
    </div>`;

  const chips = `<div class="chips" role="group" aria-label="Filter jenis aset">${['Semua', 'Crypto', 'Saham', 'Reksadana'].map((c) => `<button class="chip ${filter === c ? 'active' : ''}" data-f="${c}" aria-pressed="${filter === c}">${c}${c === 'Semua' || c === 'Crypto' ? '' : ` (${counts(c)})`}</button>`).join('')}</div>`;

  const symOf = (r: { k: 'm'; a: AssetV } | { k: 'w'; w: WalletTokenV }): string =>
    r.k === 'm' ? r.a.symbol : r.w.symbol;
  // Posisi LP tidak lagi dipotong jadi section terpisah — LP hanya tampil
  // di kartu "Posisi LP". Baris aset ber-prefix LP- tidak ikut daftar.
  const spot = shown.filter((r) => !symOf(r).startsWith('LP-'));
  const cmp = (a: (typeof spot)[number], b: (typeof spot)[number]): number => {
    const d = assetSort.key === 'nama' ? symOf(a).localeCompare(symOf(b)) : valOf(a) - valOf(b);
    return d * assetSort.dir;
  };
  const spotSorted = [...spot].sort(cmp);
  if (background) {
    // Keep cards under the reader's finger; explicit sorting still rebuilds normally.
    const order = new Map([...el.querySelectorAll<HTMLElement>('#panel-assets [data-edit], #panel-assets [data-cost]')]
      .map((row, i) => [row.dataset.edit ? `m:${row.dataset.edit}` : `w:${row.dataset.cost}`, i]));
    const rank = (row: assetRow) => order.get(row.k === 'm' ? `m:${row.a.symbol}` : `w:${row.w.asset_key ?? row.w.symbol}`) ?? Infinity;
    spotSorted.sort((a, b) => rank(a) - rank(b));
  }
  // Ringkasan daftar yang sedang tampil (mengikuti filter aktif).
  const asetTotalIdr = spotSorted.reduce((s, r) => s + valOf(r), 0);
  const asetTotalUsd = spotSorted.reduce(
    (s, r) => s + (r.k === 'm' ? (r.a.current_value_usd ?? 0) : (r.w.value_usd ?? 0)), 0);
  const asetSummary = filter === 'Crypto'
    ? `<div class="crypto-breakdown" aria-label="Hasil filter Crypto">
      <div class="between"><strong>Total Crypto</strong><strong data-live-crypto>${total(byTypeVal('crypto'))}</strong></div>
      <div class="between muted"><span>Token &amp; staking</span><strong data-live-direct>${total(cryptoDirectValue)}</strong></div>
      <div class="between"><button class="btn-ghost" type="button" data-open-position="lp">Posisi LP</button><strong data-live-lp-total>${total(lpValue)}</strong></div>
      <div class="between"><button class="btn-ghost" type="button" data-open-position="orders">Limit order &amp; DeFi</button><strong data-live-defi-total>${total(defiTotalIdr)}</strong></div>
      </div>`
    : `<div class="between wrap" style="margin:8px 0 4px"><span class="muted">Subtotal aset langsung (${spotSorted.length} aset)</span><span style="text-align:right"><strong data-live-subtotal>${total(asetTotalIdr)}</strong>${isPrivat() ? '' : `<div class="muted" data-live-subusd>${formatKnownValuation(asetTotalUsd, Boolean(coverageNotice), formatUsd)}</div>`}</span></div>`;
  // Bukti live-update: umur harga termuda di daftar (halaman refresh otomatis via SSE tiap ada perubahan).
  const newestPriceAt = spotSorted
    .filter((r) => r.k === 'm' && r.a.price_fetched_at)
    .map((r) => (r as { k: 'm'; a: AssetV }).a.price_fetched_at as string)
    .sort()
    .pop();
  const freshNote = newestPriceAt ? ` <span class="muted" style="font-weight:400;font-size:12px">• harga ${timeAgo(newestPriceAt)}</span>` : '';
  const byTypeAll = new Map(Object.entries(data.by_type));
  const compDonut = `<div class="card portfolio-composition" data-valuation-complete><h2 class="section-heading">Komposisi portofolio</h2><div class="allocation-chart">${donut(
    TYPE_META.filter(([t]) => (byTypeAll.get(t) ?? 0) > 0).map(([t, label, color]) => ({
      label,
      value: byTypeAll.get(t)!,
      color,
    })),
  )}</div></div>`;
  const hiddenHint = data.hidden_tokens > 0
    ? `<div class="muted" style="margin-top:8px;font-size:12.5px">${data.hidden_tokens} token wallet di bawah $1 / tanpa harga disembunyikan dari daftar ini — lihat di Akun &amp; Bank › Wallet.</div>`
    : '';
  const withBuyPrice = (r: { k: 'm'; a: AssetV } | { k: 'w'; w: WalletTokenV }): boolean =>
    r.k === 'm' ? r.a.total_cost_idr != null || r.a.avg_buy_price_idr > 0 : r.w.has_cost;
  const buttons =
    `<button class="btn-primary" id="btn-add">+ Tambah aset</button>
     <button class="btn-ghost" id="btn-sync">Perbarui Harga</button>
     <button class="btn-ghost" id="btn-withdraw">Tarik dana</button>
     <button class="btn-ghost" id="btn-privat" aria-label="Mode Privat" aria-pressed="${isPrivat()}">Privat</button>`;
  const analysis = shown.some(withBuyPrice)
    ? `<div class="card" data-valuation-complete><strong>Analisis Keuntungan</strong>
      <div class="between" style="margin-top:10px"><span class="muted">Laba mengambang</span><strong class="${data.floating_pl_idr >= 0 ? 'pos' : 'neg'}">${show(data.floating_pl_idr)}</strong></div>
      <div class="between" style="margin-top:6px"><span class="muted">Modal</span><strong>${show(data.total_cost_idr)}</strong></div>
      ${lpValue > 0 ? `<div class="between" style="margin-top:6px"><span class="muted">Posisi LP</span><strong>${show(lpValue)}</strong></div>` : ''}
      <div class="between" style="margin-top:6px"><span class="muted">Skor diversifikasi</span><strong>${data.diversification_score}/100</strong></div>
      <div class="muted">${data.diversification_label}</div>
    </div>`
    : '';

  // Limit order & DeFi wallet: dana dikunci di order — sudah termasuk Total Investasi.
  data_defi = defiList;
  const defiSection = defiList.length === 0 ? '<div class="card empty">Belum ada limit order atau dana DeFi yang terdeteksi.</div>' : `<div class="card lp-section">
    <div class="between"><strong>Limit Order &amp; DeFi</strong><span class="muted">${defiList.length} kelompok dana</span></div>
    <div class="between wrap" style="margin:8px 0 4px"><span class="muted">Total section ini</span><span style="text-align:right"><strong data-live-defi-total>${total(defiTotalIdr)}</strong>${isPrivat() ? '' : `<div class="muted">${formatKnownValuation(defiTotalUsd, Boolean(coverageNotice), formatUsd)}</div>`}</span></div>
    ${defiList.map((d, i) => {
      const filled = d.filled_pct === null || d.filled_pct === undefined
        ? ''
        : ` • terisi ${(d.filled_pct * 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}%`;
      const wallets = walletChips(
        d.breakdown.map((b) => b.wallet),
        d.breakdown.map((b) => b.address),
      );
      const nW = d.breakdown.length > 1 ? ` • ${d.breakdown.length} wallet` : '';
      return `<div class="acc-item clickable" data-defi="${i}" tabindex="0" role="button" title="Klik untuk rincian per wallet${escAttr(nW)}"><div class="row" style="justify-content:space-between;flex-wrap:wrap">
        <span>${d.order_side === 'output' ? `<strong>${escHtml(d.symbol)}</strong> <span class="muted">hasil fill belum ditarik</span>` : `<strong>${escHtml(d.symbol)}</strong> → <strong>${escHtml(d.output_symbol ?? '?')}</strong>`}
          <span class="muted">${escHtml(d.amount)}${escHtml(filled)}${escHtml(nW)}</span></span>
        <span style="text-align:right"><strong>${d.value_idr != null ? show(d.value_idr) : '—'}</strong>${d.value_usd != null && !isPrivat() ? `<div class="muted">${formatUsd(d.value_usd)}</div>` : ''}</span></div>
        <div class="badges" style="margin-top:6px">${wallets}${d.chains.map((c) => chainBadge(c)).join('')}</div>
      </div>`;
    }).join('')}
  </div>`;
  // The crypto filter uses portfolio totals and reuses the position panels for details.
  // A wallet API outage leaves the overall portfolio summary visible.
  let lpResult: { content: string; status: string; count: number };
  try {
    lpResult = await walletPositionsCard();
  } catch {
    lpResult = { content: '<div class="card card-error">Posisi LP gagal dimuat. Coba perbarui halaman.</div>', status: '<div class="card card-error">Status sinkron gagal dimuat.</div>', count: 0 };
  }

  // Tren nilai investasi dari snapshot harian (data asli).
  const trendCard = await wealthTrendCard({
    title: 'Tren Nilai Investasi',
    kind: 'invest',
    sub: 'Tanpa kas',
    color: '#218776',
  });

  const assetsPanel = isDesktop()
    ? `<div class="card"><div class="section-header"><h2 class="section-heading">Daftar aset</h2>${freshNote}</div>${chips}${asetSummary}<div class="tbl-wrap">${assetTable(spotSorted)}</div>${hiddenHint}</div>`
    : `<div class="asset-panel-head">${chips}${asetSummary}</div><div id="assets">${await assetCards(spotSorted)}</div>${hiddenHint}`;
  const tabs = [
    { key: 'assets', label: 'Aset', count: combined('Semua').length },
    { key: 'lp', label: 'LP', count: lpResult.count },
    { key: 'orders', label: 'Limit Order', count: defiList.length },
  ];
  if (renderId !== portfolioRenderId || location.hash !== routeHash) return;
  if (background && (isScrollActive() || location.hash !== routeHash || document.querySelector('.modal-back'))) return;
  const openPanels = new Set([...el.querySelectorAll<HTMLDetailsElement>('details[data-panel][open]')].map((d) => d.dataset.panel));
  renderContent(el, `<div class="portfolio-workspace"${coverageNotice ? ' data-partial-valuation' : ''}>
    <div class="portfolio-actions"><h1>Portofolio</h1><div class="row">${buttons}</div></div>
    ${summaryCard}
    <div class="portfolio-tools"><details class="card portfolio-insights" data-panel="insights">
      <summary><span><strong>Analisis portofolio</strong><span class="muted">Komposisi dan tren investasi</span></span><span class="detail-toggle" aria-hidden="true">⌄</span></summary>
      <div class="insights-grid">${compDonut}${trendCard}${analysis}</div>
    </details>
    ${lpResult.status}</div>
    <div class="position-tabs" data-slot="tabs-list" role="tablist" aria-label="Posisi portofolio">${tabs.map((t) => `<button id="tab-${t.key}" data-position-tab="${t.key}" data-slot="tabs-trigger" role="tab" aria-controls="panel-${t.key}" aria-selected="${positionTab === t.key}" tabindex="${positionTab === t.key ? 0 : -1}">${t.label}<span>${t.count}</span><i class="position-marker" aria-hidden="true"></i></button>`).join('')}</div>
    <section id="panel-assets" role="tabpanel" aria-labelledby="tab-assets" ${positionTab !== 'assets' ? 'hidden' : ''}>${assetsPanel}</section>
    <section id="panel-lp" role="tabpanel" aria-labelledby="tab-lp" ${positionTab !== 'lp' ? 'hidden' : ''}><a class="btn-primary lp-center-entry" href="#/portofolio/lp-center">Buka LP Center ${icons.chevronRight}</a>${lpResult.content}</section>
    <section id="panel-orders" role="tabpanel" aria-labelledby="tab-orders" ${positionTab !== 'orders' ? 'hidden' : ''}>${defiSection}</section>
  </div>`, background);
  el.removeAttribute('data-private-refresh');
  if (!background) el.querySelectorAll<HTMLDetailsElement>('details[data-panel]').forEach((d) => { d.open = openPanels.has(d.dataset.panel); });
  const tabButtons = [...el.querySelectorAll<HTMLButtonElement>('[data-position-tab]')];
  let markerAnimation: ReturnType<typeof animate> | undefined;
  const selectTab = (button: HTMLButtonElement): void => {
    const previous = tabButtons.find(t => t.getAttribute('aria-selected') === 'true');
    if (previous === button) return;
    markerAnimation?.cancel();
    positionTab = button.dataset.positionTab as typeof positionTab;
    for (const t of tabButtons) {
      const selected = t === button;
      t.setAttribute('aria-selected', String(selected)); t.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(`panel-${t.dataset.positionTab}`);
      if (panel) panel.hidden = !selected;
    }
    if (positionTab === 'lp' && !isDesktop()) {
      document.getElementById('panel-lp')?.scrollIntoView({ block: 'start' });
    }
    if (previous && !isPrivat() && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const marker = button.querySelector<HTMLElement>('.position-marker')!;
      const shift = previous.offsetLeft - button.offsetLeft;
      const scale = previous.offsetWidth / button.offsetWidth;
      markerAnimation = animate(marker, {
        transform: [`translateX(${shift}px) scaleX(${scale})`, 'none'],
      }, { duration: 0.18, ease: 'easeOut' });
    }
  };
  tabButtons.forEach((button, i) => {
    button.onclick = () => selectTab(button);
    button.onkeydown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      let index = i;
      if (e.key === 'ArrowRight') index = (i + 1) % tabButtons.length;
      else if (e.key === 'ArrowLeft') index = (i + tabButtons.length - 1) % tabButtons.length;
      else if (e.key === 'Home') index = 0;
      else if (e.key === 'End') index = tabButtons.length - 1;
      else return;
      e.preventDefault(); selectTab(tabButtons[index]); tabButtons[index].focus();
    };
  });
  el.querySelectorAll<HTMLButtonElement>('[data-open-position]').forEach(button => {
    button.onclick = () => {
      const tab = tabButtons.find(tab => tab.dataset.positionTab === button.dataset.openPosition);
      if (!tab) return;
      selectTab(tab);
      tab.focus();
    };
  });

  el.querySelectorAll('[data-f]').forEach(
    (b) => ((b as HTMLElement).onclick = () => {
      filter = (b as HTMLElement).dataset.f!;
      renderPortfolio(el);
    }),
  );
  el.querySelectorAll('[data-asset-sort]').forEach(
    (b) => ((b as HTMLElement).onclick = () => {
      const key = (b as HTMLElement).dataset.assetSort as 'nama' | 'nilai';
      assetSort = assetSort.key === key ? { key, dir: assetSort.dir === 1 ? -1 : 1 } : { key, dir: -1 };
      renderPortfolio(el);
    }),
  );
  el.querySelectorAll('[data-lpsort]').forEach(
    (b) => ((b as HTMLElement).onclick = () => {
      const key = (b as HTMLElement).dataset.lpsort as 'tvl' | 'fees' | 'pool';
      lpSort = lpSort.key === key ? { key, dir: lpSort.dir === 1 ? -1 : 1 } : { key, dir: -1 };
      renderPortfolio(el);
    }),
  );
  document.getElementById('btn-sync')!.onclick = async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Menyinkron…';
    try {
      await api.post('/api/prices/refresh', {});
      if (btn.isConnected) await renderPortfolio(el);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Perbarui Harga';
    }
  };
  document.getElementById('btn-add')!.onclick = () => openAssetForm(el);
  el.querySelector<HTMLButtonElement>('#btn-privat')!.onclick = async () => {
    markerAnimation?.cancel();
    togglePrivat();
    el.setAttribute('data-private-refresh', '');
    try {
      await renderPortfolio(el);
    } catch {
      if (location.hash !== routeHash) return;
      el.innerHTML = '<div class="card card-error" role="alert">Portofolio gagal dimuat <button class="btn-ghost">Coba lagi</button></div>';
      el.querySelector('button')!.onclick = () => void renderPortfolio(el);
    }
    el.querySelector<HTMLButtonElement>('#btn-privat')?.focus({ preventScroll: true });
  };
  document.getElementById('btn-withdraw')!.onclick = () => openWithdrawalForm(el);
  bindRowEdit(el);
  bindTrendHover(el);
}

type assetRow = { k: 'm'; a: AssetV } | { k: 'w'; w: WalletTokenV };

function contractChip(w: WalletTokenV): string {
  const address = w.asset_key?.split(':').pop();
  return address?.startsWith('0x')
    ? `<span class="wallet-chip" title="${escAttr(address)}">${escHtml(address.slice(0, 6))}…${escHtml(address.slice(-4))}</span>` : '';
}

/** Sel ASET: avatar + simbol + chip label wallet + chain badge (hanya crypto).
 * Baris wallet ditandai pill "wallet" (read-only). Server sudah menyembunyikan baris duplikat. */
function assetCell(r: assetRow): string {
  if (r.k === 'w') {
    const w = r.w;
    const labels = walletChips(w.wallets, w.wallet_addrs);
    return `<div class="row">${coinAvatar(w.symbol, { icon: w.icon, mint: w.mint, extraStyle: 'width:34px;height:34px;font-size:14px' })}<strong>${escHtml(w.symbol)}</strong><span class="wallet-chip">wallet</span></div>
      <div class="badges">${cryptoFeed(w.price_mode)}${labels}${w.chains.map((c) => chainBadge(c)).join('')}${contractChip(w)}</div>`;
  }
  const a = r.a;
  const chains = a.type === 'crypto' && a.chain ? chainBadge(a.chain) : '';
  return `<div class="row">${coinAvatar(a.symbol, { icon: a.icon, mint: a.mint, extraStyle: 'width:34px;height:34px;font-size:14px' })}<strong>${escHtml(a.symbol)}</strong></div>
    ${a.type !== 'crypto' ? `<div class="muted">${escHtml(a.name || a.symbol)}</div>` : ''}
    ${a.type === 'crypto' ? `<div class="badges">${cryptoFeed(a.price_mode)}${chains}</div>` : ''}`;
}

function assetTable(rows: assetRow[]): string {
  if (rows.length === 0) return '<div class="empty">Belum ada aset pada filter ini.</div>';
  const arrow = (k: 'nama' | 'nilai'): string => (assetSort.key === k ? (assetSort.dir === 1 ? ' ↑' : ' ↓') : '');
  return `<table class="data assets"><thead><tr>
    <th class="col-aset sortable" data-asset-sort="nama">Aset${arrow('nama')}</th><th class="col-jenis">Jenis</th><th class="col-qty" style="text-align:right">Qty</th><th class="col-harga" style="text-align:right">Harga</th><th class="col-nilai sortable" data-asset-sort="nilai" style="text-align:right">Nilai${arrow('nilai')}</th><th class="col-pl" style="text-align:right">P/L</th>
  </tr></thead><tbody>${rows
    .map((r) => {
      if (r.k === 'w') {
        const w = r.w;
        return `<tr data-cost="${escAttr(w.asset_key ?? w.symbol)}" tabindex="0" title="Klik untuk lihat detail ${escAttr(w.symbol)}">
        <td>${assetCell(r)}</td>
        <td><span class="type-chip">${typeLabel('crypto')}</span></td>
        <td style="text-align:right">${escHtml(w.amount)}</td>
        <td data-live-price style="text-align:right">${w.price_idr != null ? show(w.price_idr) : '—'}${w.price_usd != null ? `<div class="muted">${formatUsd(w.price_usd)}</div>` : ''}</td>
        <td data-live-value style="text-align:right"><strong>${w.value_idr != null ? show(w.value_idr) : '—'}</strong>${w.value_usd != null ? `<div class="muted">${formatUsd(w.value_usd)}</div>` : ''}</td>
        <td data-live-pl style="text-align:right">${plCell(w.pl_idr, w.pl_percent)}</td>
      </tr>`;
      }
      const a = r.a;
      return `<tr class="clickable" data-edit="${escAttr(a.symbol)}" tabindex="0" title="Klik untuk lihat detail ${escAttr(a.symbol)}">
      <td>${assetCell(r)}</td>
      <td><span class="type-chip">${typeLabel(a.type)}</span></td>
      <td style="text-align:right">${escHtml(a.qty)}</td>
      <td data-live-price style="text-align:right">${assetPrice(a)}${a.price_date ? `<div class="muted">${escHtml(a.price_date)}${a.is_stale ? ' · harga lama' : ''}</div>` : ''}${usdNote(a.current_price_usd, a.type === 'crypto')}</td>
      <td data-live-value style="text-align:right"><strong>${a.current_value_idr != null ? show(a.current_value_idr) : '—'}</strong>${a.type === 'crypto' && a.current_value_usd != null ? `<div class="muted">${formatUsd(a.current_value_usd)}</div>` : ''}</td>
      <td data-live-pl style="text-align:right">${a.type !== 'crypto' ? '<div class="muted">P/L total</div>' : ''}${plCell(a.pl_idr, a.pl_percent)}${dailyPl(a)}</td>
    </tr>`;
    })
    .join('')}</tbody></table>`;
}

async function assetCards(rows: assetRow[]): Promise<string> {
  if (rows.length === 0) return `<div class="card empty"><div class="big">◈</div>Belum ada aset. Tambahkan HYPE, SOL, atau BBCA.JK.</div>`;
  const cards = rows.map((r) => {
    if (r.k === 'w') {
      const w = r.w;
      const labels = walletChips(w.wallets, w.wallet_addrs);
      return `<div class="card asset-card" data-cost="${escAttr(w.asset_key ?? w.symbol)}" tabindex="0" role="button" aria-label="Lihat detail ${escAttr(w.symbol)}">
        <div class="row" style="align-items:center">
          ${coinAvatar(w.symbol, { icon: w.icon, mint: w.mint })}
          <div class="grow"><strong>${escHtml(w.symbol)}</strong> <span class="type-chip">${typeLabel('crypto')}</span>
            <div class="muted" data-live-price>${escHtml(w.amount)} × ${w.price_idr != null ? show(w.price_idr) : '—'}${usdNote(w.price_usd, true)}</div>
            <div class="badges">${cryptoFeed(w.price_mode)}${labels}<span class="wallet-chip">wallet</span>${w.chains.map((c) => chainBadge(c)).join('')}${contractChip(w)}</div>
          </div>
        </div>
        <div class="asset-stats">
          <div data-live-value><span class="eyebrow">Nilai</span><strong>${w.value_idr != null ? show(w.value_idr) : '—'}</strong>${usdNote(w.value_usd, true)}</div>
          <div data-live-pl><span class="eyebrow">P/L</span>${plStat(w.pl_idr, w.pl_percent)}</div>
        </div>
      </div>`;
    }
    const a = r.a;
    const isCrypto = a.type === 'crypto';
    return `<div class="card asset-card" data-edit="${escAttr(a.symbol)}" tabindex="0" role="button" aria-label="Lihat detail ${escAttr(a.symbol)}">
      <div class="row" style="align-items:center">
        ${coinAvatar(a.symbol, { icon: a.icon, mint: a.mint })}
        <div class="grow"><strong>${escHtml(a.symbol)}</strong> <span class="type-chip">${typeLabel(a.type)}</span>
          ${!isCrypto ? `<div class="muted">${escHtml(a.name || a.symbol)}</div>` : ''}
          <div class="muted" data-live-price>${escHtml(a.qty)} × ${assetPrice(a)}${usdNote(a.current_price_usd, isCrypto)}</div>
          ${isCrypto ? `<div class="badges">${cryptoFeed(a.price_mode)}${a.chain ? chainBadge(a.chain) : ''}</div>` : ''}
        </div>
      </div>
      <div class="asset-stats">
        <div data-live-value><span class="eyebrow">Nilai</span><strong>${a.current_value_idr != null ? show(a.current_value_idr) : '—'}</strong>${usdNote(a.current_value_usd, isCrypto)}</div>
        <div data-live-pl><span class="eyebrow">P/L${!isCrypto ? ' total' : ''}</span>${plStat(a.pl_idr, a.pl_percent)}${dailyPl(a)}</div>
      </div>
    </div>`;
  });
  return cards.join('');
}

/** Bind klik baris tabel + kartu: selalu buka detail dulu, aksi edit/harga beli ada di dalam detail. */
function bindRowEdit(el: HTMLElement): void {
  el.querySelectorAll('[data-edit]').forEach((row) => {
    const open = () => openAssetDetail(el, (row as HTMLElement).dataset.edit!);
    (row as HTMLElement).onclick = open;
    (row as HTMLElement).onkeydown = (e) => {
      if ((e as KeyboardEvent).key === 'Enter') open();
    };
  });
  // Baris wallet read-only: klik membuka detail (harga beli ada di dalam detail).
  el.querySelectorAll('[data-cost]').forEach((row) => {
    if ((row as HTMLElement).tagName === 'BUTTON') return; // tombol kecil ditangani sendiri
    const open = (e: Event) => {
      if ((e.target as HTMLElement).closest('[data-cost-btn],button,a')) return;
      const sym = (row as HTMLElement).getAttribute('data-cost')!;
      openAssetDetail(el, sym, 'wallet');
    };
    (row as HTMLElement).style.cursor = 'pointer';
    (row as HTMLElement).onclick = open as EventListener;
    (row as HTMLElement).onkeydown = (e) => {
      if ((e as KeyboardEvent).key === 'Enter') open(e);
    };
  });
  el.querySelectorAll('button[data-cost]').forEach((b) => {
    (b as HTMLElement).onclick = (e) => {
      e.stopPropagation();
      openAssetDetail(el, (b as HTMLElement).dataset.cost!, 'wallet');
    };
  });
  // mobile cards rendered? (desktop has none, but safe)
  el.querySelectorAll('.asset-card[data-edit]').forEach((c) => {
    (c as HTMLElement).onclick = (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      openAssetDetail(el, (c as HTMLElement).dataset.edit!);
    };
  });
  // Limit order: klik baris membuka popup rincian per wallet (klik chip wallet = tab onchain).
  el.querySelectorAll('[data-defi]').forEach((row) => {
    const open = (e: Event) => {
      if ((e.target as HTMLElement).closest('a')) return;
      openDefiDetail(Number((row as HTMLElement).dataset.defi));
    };
    (row as HTMLElement).style.cursor = 'pointer';
    (row as HTMLElement).onclick = open as EventListener;
    (row as HTMLElement).onkeydown = (e) => {
      if ((e as KeyboardEvent).key === 'Enter' && !(e.target as HTMLElement).closest('a')) open(e);
    };
  });
  el.querySelectorAll('.asset-card[data-cost]').forEach((c) => {
    (c as HTMLElement).onclick = (e) => {
      if ((e.target as HTMLElement).closest('button,a')) return;
      openAssetDetail(el, (c as HTMLElement).dataset.cost!, 'wallet');
    };
  });
}

/** Detail aset: klik baris/kartu selalu mendarat di sini dulu.
 *  Manual → info lengkap + tombol Ubah; wallet → info + tombol isi harga beli. */
function openAssetDetail(el: HTMLElement, symbol: string, source: 'manual' | 'wallet' = 'manual'): void {
  const symU = symbol.toUpperCase();
  const manual = source === 'manual' ? data_assets.find((a) => a.symbol.toUpperCase() === symU) : undefined;
  const wallet = data_wallets.find((w) => w.asset_key === symbol) ?? data_wallets.find((w) => w.symbol.toUpperCase() === symU);
  const kv = (k: string, v: string): string =>
    `<div class="between" style="margin-top:6px"><span class="muted">${k}</span><strong style="text-align:right">${v}</strong></div>`;
  if (manual) {
    const a = manual;
    const isCrypto = a.type === 'crypto';
    const pl = isPrivat() ? '•••' : (a.pl_idr === null || a.pl_percent === null
      ? '—'
      : `${formatIdr(a.pl_idr)} (${formatPct(a.pl_percent)})`);
    const { close, el: body } = openModal(`Detail ${a.symbol}`, `
      <div class="muted" style="margin-top:0">${a.name || ''} • <span class="type-chip">${typeLabel(a.type)}</span>${isCrypto && a.chain ? ` ${chainBadge(a.chain)}` : ''}</div>
      ${kv('Jumlah (qty)', a.qty)}
      ${kv('Harga beli rata-rata', a.avg_buy_price_idr > 0 ? show(a.avg_buy_price_idr) : '—')}
      ${kv('Harga sekarang', assetPrice(a))}
      ${isCrypto && a.current_price_usd != null ? kv('Harga (USD)', formatUsd(a.current_price_usd)) : ''}
      ${kv('Nilai sekarang', a.current_value_idr != null ? show(a.current_value_idr) : '—')}
      ${kv('Modal', show(a.cost_idr))}
      ${kv('P/L', pl)}
      ${!isCrypto ? dailyPl(a) + '<p class="muted">Perubahan harga/NAB dibanding publikasi sebelumnya, tanpa dividen. Menggunakan jumlah unit saat ini.</p>' : ''}
      ${a.price_date ? kv('Tanggal harga/NAB', escHtml(a.price_date)) : ''}
      ${kv('Sumber harga', a.price_source ?? '—')}
      ${kv('Diperbarui', a.price_fetched_at ? timeAgo(a.price_fetched_at) : '—')}
      ${a.is_stale ? '<div class="muted" style="margin-top:4px">Harga basi — coba Perbarui Harga.</div>' : ''}
      <button class="btn-primary" id="d-edit">Ubah aset</button>
      ${Number(a.qty) > 0 ? '<button class="btn-ghost" id="d-withdraw" style="width:100%;margin-top:8px">Withdraw</button>' : ''}`);
    (body.querySelector('#d-edit') as HTMLButtonElement).onclick = () => {
      close();
      openAssetForm(el, a.symbol);
    };
    const withdrawButton = body.querySelector<HTMLButtonElement>('#d-withdraw');
    if (withdrawButton) withdrawButton.onclick = () => {
      close();
      openWithdrawalForm(el, a);
    };
    return;
  }
  if (wallet) {
    const w = wallet;
    const cost = w.cost_idr ?? data_costCache[symU] ?? null;
    const pl = isPrivat() ? '•••' : (w.pl_idr === null || w.pl_percent === null
      ? '— (isi harga beli)'
      : `${formatIdr(w.pl_idr)} (${formatPct(w.pl_percent)})`);
    const labels = walletChips(w.wallets, w.wallet_addrs);
    const { close, el: body } = openModal(`Detail ${w.symbol}`, `
      <div class="muted" style="margin-top:0">${w.name || ''} • <span class="type-chip">crypto</span> <span class="wallet-chip">wallet</span></div>
      <div class="badges" style="margin-top:6px">${labels} ${w.chains.map((c) => chainBadge(c)).join(' ')}${contractChip(w)}</div>
      ${kv('Jumlah', w.amount)}
      ${kv('Harga sekarang', w.price_idr != null ? show(w.price_idr) : '—')}
      ${w.price_usd != null ? kv('Harga (USD)', formatUsd(w.price_usd)) : ''}
      ${kv('Nilai sekarang', w.value_idr != null ? show(w.value_idr) : '—')}
      ${kv('Harga beli (input manual)', cost != null ? show(cost) : '—')}
      ${kv('P/L', pl)}
      <p class="muted" style="margin-bottom:0">Posisi wallet read-only — tidak bisa diubah/hapus dari sini. P/L dihitung dari harga beli yang Anda isi.</p>
      ${w.asset_key ? '<p class="muted">Harga beli per kontrak belum tersedia; P/L tidak dihitung dari ticker yang sama.</p>' : `<button class="btn-primary" id="d-cost">${cost != null ? 'Ubah harga beli' : 'Isi harga beli'}</button>`}
      ${Number(w.amount) > 0 ? '<button class="btn-ghost" id="d-withdraw" style="width:100%;margin-top:8px">Withdraw</button>' : ''}`);
    const costButton = body.querySelector('#d-cost') as HTMLButtonElement | null;
    if (costButton) costButton.onclick = () => {
      close();
      openCostForm(el, w.symbol);
    };
    const withdrawButton = body.querySelector<HTMLButtonElement>('#d-withdraw');
    if (withdrawButton) withdrawButton.onclick = () => {
      close();
      openWithdrawalForm(el, w);
    };
    return;
  }
  // Fallback: simbol tidak dikenal (mis. data basi) — buka form yang relevan.
  if (data_costCache[symU] != null) openCostForm(el, symbol);
  else openAssetForm(el, symbol);
}

type WithdrawalAsset = { key: string; symbol: string; name: string; type: string } & (
  { source: 'manual'; qty: string } | { source: 'wallet'; chains: string[] }
);

function openWithdrawalForm(el: HTMLElement, initial?: AssetV | WalletTokenV): void {
  const { close, el: body } = openModal('Withdraw', `
    <form id="withdraw-form">
      <label for="w-type">Jenis aset</label><select id="w-type" required disabled><option value="">Memuat jenis aset…</option></select>
      <label for="w-asset">Aset</label><select id="w-asset" required disabled><option value="">Pilih jenis aset dulu</option></select>
      <div id="w-units" hidden>
        <label for="w-qty">Jumlah yang dicairkan</label><input id="w-qty" data-number="decimal" inputmode="decimal" required disabled />
      </div>
      <p class="muted" id="w-wallet" hidden>Jumlah token mengikuti sinkronisasi wallet.</p>
      <label for="w-amount">Rupiah bersih yang diterima</label><input id="w-amount" data-number inputmode="numeric" placeholder="Contoh: 10.500" required />
      <label for="w-bank">Rekening tujuan</label><select id="w-bank" required disabled><option value="">Memuat rekening…</option></select>
      ${occurredAtField()}
      <label for="w-note">Catatan (opsional)</label><input id="w-note" maxlength="500" />
      <p class="muted" id="w-status" role="status"></p>
      <button type="submit" class="btn-primary" id="w-save" disabled>Withdraw</button>
    </form>`);
  const form = body.querySelector<HTMLFormElement>('#withdraw-form')!;
  const type = form.querySelector<HTMLSelectElement>('#w-type')!;
  const asset = form.querySelector<HTMLSelectElement>('#w-asset')!;
  const units = form.querySelector<HTMLElement>('#w-units')!;
  const qty = form.querySelector<HTMLInputElement>('#w-qty')!;
  const walletHint = form.querySelector<HTMLElement>('#w-wallet')!;
  const amount = form.querySelector<HTMLInputElement>('#w-amount')!;
  const bank = form.querySelector<HTMLSelectElement>('#w-bank')!;
  const save = form.querySelector<HTMLButtonElement>('#w-save')!;
  const status = form.querySelector<HTMLElement>('#w-status')!;
  let assets: WithdrawalAsset[] = [];
  let submitting = false;
  const assetKey = (a: WithdrawalAsset) => `${a.source}:${a.key}`;
  const selectedAsset = () => assets.find((a) => assetKey(a) === asset.value);
  const updateSave = () => { save.disabled = submitting || type.disabled || bank.disabled; };
  const updateAsset = () => {
    const selected = selectedAsset();
    const manual = selected?.source === 'manual' ? selected : undefined;
    units.hidden = qty.disabled = !manual;
    qty.value = '';
    qty.placeholder = manual ? `Tersedia ${manual.qty}` : '';
    walletHint.hidden = selected?.source !== 'wallet';
    updateSave();
  };
  const updateChoices = (selected = '') => {
    const choices = assets.filter((a) => a.type === type.value);
    asset.replaceChildren(new Option(type.value ? 'Pilih aset' : 'Pilih jenis aset dulu', ''));
    for (const a of choices) {
      const label = [a.symbol, a.name && a.name !== a.symbol ? a.name : ''];
      if (a.source === 'wallet') {
        label.push(`Wallet (${a.chains.join(', ')})`);
        if (a.key !== a.symbol) label.push(`…${a.key.slice(-6)}`);
      }
      asset.add(new Option(label.filter(Boolean).join(' • '), assetKey(a)));
    }
    asset.disabled = !choices.length;
    if (choices.some((a) => assetKey(a) === selected)) asset.value = selected;
    updateAsset();
  };
  const input = (id: string) => form.querySelector<HTMLInputElement>(id)!.value.trim();
  const setStatus = (message: string) => { status.textContent = message; };
  form.addEventListener('invalid', (event) => {
    const field = event.target as HTMLInputElement | HTMLSelectElement;
    if (field !== form.querySelector(':invalid')) return;
    const label = field.labels?.[0]?.textContent?.toLowerCase();
    setStatus(field.validity.valueMissing && label
      ? `${field instanceof HTMLSelectElement ? 'Pilih' : 'Isi'} ${label}.`
      : field.validationMessage);
  }, true);
  type.onchange = () => updateChoices();
  asset.onchange = updateAsset;
  form.addEventListener('input', () => { if (!submitting) setStatus(''); });
  void Promise.all([api.get('/api/portfolio/withdrawal-assets'), api.get('/api/accounts')]).then(([assetData, accountData]) => {
    assets = (assetData as WithdrawalAsset[]).sort((a, b) => a.symbol.localeCompare(b.symbol));
    type.replaceChildren(new Option(assets.length ? 'Pilih jenis aset' : 'Belum ada aset yang bisa dicairkan', ''));
    for (const [key, label] of TYPE_META) {
      if (assets.some((a) => a.type === key)) type.add(new Option(label, key));
    }
    type.disabled = !assets.length;
    const banks = (accountData as TxAccountRef[]).filter((a) => a.type === 'bank' && a.is_active);
    bank.innerHTML = `<option value="">${banks.length ? 'Pilih rekening' : 'Belum ada rekening bank aktif'}</option>`
      + banks.map((a) => `<option value="${a.id}">${escHtml(a.name)}</option>`).join('');
    bank.disabled = !banks.length;
    const candidates = initial ? assets.filter((a) => a.source === initial.source && a.symbol === initial.symbol) : [];
    const preselected = candidates.find((a) => a.key === (initial?.source === 'wallet' ? initial.asset_key : initial?.symbol))
      ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (initial) type.value = initial.type;
    updateChoices(preselected ? assetKey(preselected) : '');
  }).catch((err: Error) => {
    type.replaceChildren(new Option('Gagal memuat aset', ''));
    bank.replaceChildren(new Option('Rekening belum tersedia', ''));
    setStatus(err.message);
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    const selected = selectedAsset();
    if (!selected) {
      setStatus('Pilih aset yang ingin dicairkan.');
      return;
    }
    submitting = true;
    updateSave();
    save.classList.add('btn-loading');
    setStatus('Menyimpan pencairan…');
    try {
      const date = input('#f-date');
      await postFinance('/api/portfolio/withdrawals', {
        source: selected.source,
        symbol: selected.symbol,
        ...(selected.source === 'manual' ? { qty: readDecimal(qty) } : { asset_key: selected.key }),
        amount_idr: readNumber(amount, 1),
        account_id: Number(bank.value),
        note: input('#w-note'),
        ...(date ? { occurred_at: readOccurredAt(body) } : {}),
      }, `Pencairan ${selected.symbol}`);
    } catch (err) {
      setStatus((err as Error).message);
      submitting = false;
      updateSave();
      save.classList.remove('btn-loading');
      return;
    }
    invalidateTxCache();
    close();
    if (location.hash.startsWith('#/portofolio')) void renderPortfolio(el);
  };
}

/** Harga beli token wallet: satu-satunya sumber P/L wallet. Kosong = "-". */
function openCostForm(el: HTMLElement, symbol: string): void {
  const current = (data_costCache[symbol.toUpperCase()] ?? null) as number | null;
  const { close, el: body } = openModal(`Harga beli ${symbol}`, `
    <p class="muted" style="margin-top:0">Posisi wallet read-only. P/L hanya dihitung dari harga beli yang Anda isi di sini.</p>
    <label for="c-buy">Harga beli rata-rata (Rp)</label><input id="c-buy" data-number value="${current ?? ''}" placeholder="cth. 1.500.000" inputmode="numeric" />
    <button class="btn-primary" id="c-save">Simpan</button>
    ${current !== null ? '<button class="btn-danger-ghost" id="c-del" style="width:100%;margin-top:8px">Hapus harga beli</button>' : ''}`);
  const saveBtn = body.querySelector('#c-save') as HTMLButtonElement;
  saveBtn.onclick = async (e) => {
    const btn = e.target as HTMLButtonElement;
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add('btn-loading');
    try {
      await api.put('/api/cost-basis', {
        symbol,
        buy_price_idr: readNumber(body.querySelector('#c-buy')!),
      });
      close();
      renderPortfolio(el);
    } catch (err) {
      alert((err as Error).message);
      btn.disabled = false;
      btn.classList.remove('btn-loading');
    }
  };
  const del = body.querySelector('#c-del') as HTMLButtonElement | null;
  if (del) {
    del.onclick = async () => {
      try {
        await api.del(`/api/cost-basis/${symbol}`);
        close();
        renderPortfolio(el);
      } catch (err) {
        alert((err as Error).message);
      }
    };
  }
}

function openAssetForm(el: HTMLElement, symbol?: string): void {
  const cur = symbol ? data_assets.find((a) => a.symbol === symbol) : undefined;
  const typeVal = cur?.type ?? 'crypto';
  const qtyVal = cur?.qty ?? '1';
  const buyVal = cur && cur.avg_buy_price_idr > 0 ? String(cur.avg_buy_price_idr) : '';
  const { close, el: body } = openModal(symbol ? `Ubah ${symbol}` : 'Tambah Aset', `
    <label for="a-type">Tipe</label><select id="a-type"><option value="crypto" ${typeVal === 'crypto' ? 'selected' : ''}>Crypto</option><option value="saham" ${typeVal === 'saham' ? 'selected' : ''}>Saham (.JK)</option><option value="reksadana" ${typeVal === 'reksadana' ? 'selected' : ''}>Reksadana</option></select>
    ${symbol ? '' : '<label for="a-sym">Simbol (cth. HYPE / BBCA.JK)</label><input id="a-sym" />'}
    <label for="a-qty">Jumlah (qty)</label><input id="a-qty" data-number="decimal" value="${escAttr(qtyVal)}" placeholder="cth. 0,25" inputmode="decimal" />
    <label for="a-buy">Harga beli rata-rata (Rp) — kosongkan bila lupa</label><input id="a-buy" data-number value="${buyVal}" placeholder="cth. 1.500.000" inputmode="numeric" />
    <label for="a-cost">Total modal (Rp, opsional; dipakai jika diisi)</label><input id="a-cost" data-number inputmode="numeric" value="${cur?.total_cost_idr ?? ''}" />
    <label for="a-now">Harga/NAB sekarang manual (opsional)</label><input id="a-now" data-number="decimal" inputmode="decimal" />
    <p class="muted">Reksadana otomatis: RD66, RD838, RD984, RD13, RD1544. Saham menggunakan simbol .JK dan qty dalam lembar.</p>
    <button class="btn-primary" id="a-save">Simpan</button>
    ${symbol ? '<button class="btn-danger-ghost" id="a-del" style="width:100%;margin-top:8px">Hapus aset</button>' : ''}`);
  const save = body.querySelector<HTMLButtonElement>('#a-save')!;
  save.onclick = async () => {
    if (save.disabled) return;
    save.disabled = true;
    save.classList.add('btn-loading');
    const field = (id: string) => body.querySelector<HTMLInputElement>(id)!;
    const v = (id: string) => field(id).value;
    const type = v('#a-type');
    // Kosong = tidak diubah: kirim harga beli tersimpan, jangan ditimpa jadi 0.
    const buyRaw = v('#a-buy').trim();
    try {
      await api.put('/api/portfolio', {
        type,
        symbol: symbol ?? v('#a-sym'),
        qty: readDecimal(field('#a-qty')),
        avg_buy_price_idr: buyRaw === '' ? (cur?.avg_buy_price_idr ?? 0) : readNumber(field('#a-buy')),
        name: cur?.name ?? '',
        total_cost_idr: v('#a-cost').trim() === '' ? null : readNumber(field('#a-cost')),
        ...(v('#a-now').trim() ? { price_idr: readNumber(field('#a-now')) } : {}),
      });
    } catch (err) {
      alert((err as Error).message);
      save.disabled = false;
      save.classList.remove('btn-loading');
      return;
    }
    if (filter !== 'Semua' && filter.toLowerCase() !== type) filter = 'Semua';
    positionTab = 'assets';
    close();
    try {
      await renderPortfolio(el);
    } catch {
      alert('Aset tersimpan. Daftar aset belum berhasil dimuat ulang.');
    }
  };
  const del = body.querySelector('#a-del') as HTMLButtonElement | null;
  if (del && symbol) {
    del.onclick = async () => {
      if (!confirm(`Hapus aset ${symbol}?`)) return;
      try {
        await api.del(`/api/portfolio/${symbol}`);
        close();
        renderPortfolio(el);
      } catch (err) {
        alert((err as Error).message);
      }
    };
  }
}

/** Popup rincian limit order per wallet pembentuk baris gabungan. */
function openDefiDetail(idx: number): void {
  const d = data_defi[idx];
  if (!d) return;
  const filled = (f: number | null): string =>
    f === null || f === undefined ? '—' : `${(f * 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}%`;
  const rows = d.breakdown
    .map(
      (b) => `<tr><td>${b.address ? `<a href="${escAttr(walletUrl(b.address))}" target="_blank" rel="noopener" title="Lihat detail onchain">${escHtml(b.wallet)}</a>` : escHtml(b.wallet)}</td>
        <td style="text-align:right">${escHtml(b.amount)}</td>
        <td style="text-align:right"><strong>${b.value_idr != null ? show(b.value_idr) : '—'}</strong>${b.value_usd != null && !isPrivat() ? `<div class="muted">${formatUsd(b.value_usd)}</div>` : ''}</td>
        <td style="text-align:right">${filled(b.filled_pct)}</td></tr>`,
    )
    .join('');
  const breakdown = isDesktop()
    ? `<div class="tbl-wrap"><table class="data"><thead><tr><th>Wallet</th><th style="text-align:right">Qty</th><th style="text-align:right">Nilai</th><th style="text-align:right">Terisi</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : d.breakdown.map((b) => `<div class="order-wallet-detail">${walletChip(b.wallet, b.address ? walletUrl(b.address) : null)}
      <div class="between"><span class="muted">Jumlah</span><strong>${escHtml(b.amount)}</strong></div>
      <div class="between"><span class="muted">Nilai</span><strong>${b.value_idr != null ? show(b.value_idr) : '—'}</strong></div>
      <div class="between"><span class="muted">Terisi</span><strong>${filled(b.filled_pct)}</strong></div></div>`).join('');
  openModal(d.order_side === 'output' ? `Hasil fill ${d.symbol} belum ditarik` : `${d.symbol} → ${d.output_symbol ?? '?'}`, `
    <div class="between"><span class="muted">Total terkunci</span><strong>${d.value_idr != null ? show(d.value_idr) : '—'}</strong></div>
    <div class="between" style="margin-top:4px"><span class="muted">Terisi (rata-rata)</span><strong>${filled(d.filled_pct)}</strong></div>
    <div class="muted" style="margin:8px 0 4px">${escHtml(d.protocol)} • terbagi di ${d.breakdown.length} wallet:</div>
    ${breakdown}
    <p class="muted" style="margin-bottom:0">Posisi wallet read-only — dana dikunci di order onchain.</p>`);
}

/** Pesan status per provider dari sync_status (ramah, tanpa stack trace). */
function providerWarnings(
  rows: Array<{ provider: string; last_success_at: string | null; last_error: string | null }>,
  wallets: Array<{ id: number; label: string }>,
): string[] {
  void wallets;
  const LABEL: Record<string, string> = {
    'jupiter-portfolio-v1': 'Jupiter',
    'jupiter-staking-v2': 'Jupiter Staking',
    'jupiter-limit-v2': 'Jupiter Limit Order',
    'solana-rpc-fallback': 'Solana RPC',
    'meteora-dlmm': 'Meteora DLMM',
    'meteora-damm-v2': 'Meteora DAMM v2',
    debank: 'DeBank',
    'evm-explorer': 'Blockscout',
    'evm-rpc': 'EVM RPC',
    ethplorer: 'Ethplorer',
    'hyperliquid-spot': 'HyperCore',
    'debank-budget': 'Kuota DeBank',
  };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.provider.startsWith('tier-') || r.provider.endsWith('-stub')) continue;
    if (!r.last_error) continue;
    if (seen.has(r.provider)) continue;
    seen.add(r.provider);
    const label = LABEL[r.provider] ?? r.provider;
    const err = r.last_error;
    if (/JUPITER_API_KEY belum diisi/.test(err)) out.push('Belum tersinkron: JUPITER_API_KEY belum diisi — token Solana memakai RPC publik.');
    else if (/DEBANK_ACCESS_KEY belum diisi/.test(err)) out.push('DeBank belum dikonfigurasi — cakupan EVM lainnya terbatas; adapter langsung tetap berjalan.');
    else if (/tidak ditemukan \(404\)/.test(err)) out.push(`${label}: endpoint wallet belum terverifikasi — memakai data terakhir.`);
    else if (/Circuit terbuka/.test(err)) out.push(`${label}: diistirahatkan sementara setelah gagal beruntun.`);
    else out.push(`${label}: ${err.slice(0, 90)}`);
    if (out.length >= 4) break;
  }
  return out;
}

/** Wallet tracker section: posisi LP per pool (tanpa filter — kolom Chain/Wallet ada di tabel). */
async function walletPositionsCard(): Promise<{ content: string; status: string; count: number }> {
  let wallets: Array<{ id: number; label: string; address: string; network_type: string }> = [];
  let lp: Array<{
    wallet_id: number; wallet_label: string; pool_address: string; pair: string; protocol: string; chain_id: string;
    position_value_usd: number | null; unclaimed_fees_usd: number | null; pool_tvl_usd: number | null;
    in_range: number | null; position_address: string;
  }> = [];
  let lpSummary: { total_fees_usd: number; total_position_usd: number; count: number } = { total_fees_usd: 0, total_position_usd: 0, count: 0 };
  let dlmm: DlmmWalletSnapshot[] = [];
  let health: { mode: string; last_success_at: string | null } = { mode: 'empty', last_success_at: null };
  let tiers: Record<string, { intervalSec: number; activeIntervalSec: number; lastSuccessAt: string | null; throttled: boolean; note: string | null }> | null = null;
  let usdIdr: number | null = null;
  let pendingWallets = false;
  let debankWarn = '';
  let debankProj = '';
  let providerWarns: string[] = [];
  try {
    const reg = (await api.get('/api/wallets/registry')) as { wallets: typeof wallets };
    wallets = reg.wallets;
    const lpr = (await api.get('/api/wallets/lp')) as { summary: typeof lpSummary; positions: typeof lp; meteora_dlmm?: DlmmWalletSnapshot[] };
    lp = lpr.positions;
    lpSummary = lpr.summary;
    dlmm = lpr.meteora_dlmm ?? [];
    const st = (await api.get('/api/wallets/status')) as {
      health: typeof health; usd_idr: number | null; pending_wallets?: number;
      tiers?: Record<string, { intervalSec: number; activeIntervalSec: number; lastSuccessAt: string | null; throttled: boolean; note: string | null }>;
      sync_status: Array<{ provider: string; wallet_id: number | null; last_success_at: string | null; last_error: string | null }>;
      debank: { configured: boolean; units_remaining: number | null; budget: number; used_24h: number | null; calls_24h: Record<string, number> };
    };
    health = st.health;
    tiers = st.tiers ?? null;
    usdIdr = st.usd_idr || null;
    pendingWallets = Boolean(st.pending_wallets);
    if (st.debank.configured && st.debank.budget > 0 && st.debank.units_remaining !== null && st.debank.units_remaining <= 0) {
      debankWarn = 'Unit DeBank habis — sync EVM otomatis dihentikan. Isi ulang unit di cloud.debank.com.';
    } else if (!st.debank.configured) {
      debankWarn = 'Cakupan EVM parsial: DeBank belum dikonfigurasi. Saldo dan LP dari adapter langsung tetap termasuk total.';
    }
    // Status per provider (dari sync_status, tanpa key material ke frontend).
    providerWarns = providerWarnings(st.sync_status ?? [], wallets);
    if (st.debank.configured && st.debank.used_24h !== null) {
      debankProj = `DeBank 24 jam: ${st.debank.used_24h} unit dipakai${st.debank.budget > 0 ? ` dari anggaran ${st.debank.budget}/hari` : ''}.`;
    }
  } catch {
    throw new Error('Data posisi wallet gagal dimuat');
  }
  if (wallets.length === 0) {
    return { content: '<div class="card empty">Belum ada wallet. Tambahkan di Akun &amp; Bank › Wallet.</div>', status: '<div class="card sync-summary">Data wallet belum tersedia.</div>', count: 0 };
  }
  const evmSlow = tiers?.evm?.throttled || tiers?.evm?.note ? `<span class="range-chip out">EVM melambat (hemat unit)</span>` : '';
  const badge = health.mode === 'live'
    ? `<span class="badge live"><span class="dot pulse"></span>Sinkron Live</span>`
    : `<span class="badge"><span class="dot"></span>Tertunda${health.last_success_at ? ` • ${timeAgo(health.last_success_at)}` : ''}</span>`;
  const walletChipFor = (id: number): string => {
    const w = wallets.find((x) => x.id === id);
    const label = w?.label ?? 'Wallet';
    return walletChip(label, w?.address ? walletUrl(w.address) : null);
  };
  /** Sel nilai ganda: Rp tebal + $ muted (seperti kolom Nilai di Daftar Aset). */
  const idrBoth = (usd: number | null): string => {
    if (usd === null) return '—';
    if (isPrivat()) return '•••';
    return `<strong>${usdIdr === null ? '—' : formatIdr(Math.round(usd * usdIdr))}</strong><div class="muted">${formatUsd(usd)}</div>`;
  };
  const lpTvl = pendingWallets || lp.some(p => p.position_value_usd === null) ? null : lpSummary.total_position_usd;
  const lpFees = pendingWallets || lp.some(p => p.unclaimed_fees_usd === null) ? null : lpSummary.total_fees_usd;
  const lpGrandUsd = lpTvl === null || lpFees === null ? null : lpTvl + lpFees;

  let body = '';
  {
    const val = (p: typeof lp[number], k: 'tvl' | 'fees' | 'pool'): number =>
      k === 'tvl' ? (p.position_value_usd ?? -1) : k === 'fees' ? (p.unclaimed_fees_usd ?? -1) : (p.pool_tvl_usd ?? -1);
    const rows = [...lp]
      .sort((a, b) => (val(a, lpSort.key) - val(b, lpSort.key)) * (lpSort.dir === 1 ? 1 : -1));
    const arrow = (k: 'tvl' | 'fees' | 'pool'): string => (lpSort.key === k ? (lpSort.dir === 1 ? ' ↑' : ' ↓') : '');
    const head = `<div class="between wrap" style="margin-bottom:4px"><span class="muted">Total Posisi LP (${lpSummary.count} pool)</span><div class="lp-value">${idrBoth(lpGrandUsd)}</div></div>
    <div class="between wrap" style="margin-bottom:8px"><div class="muted">TVL posisi <div class="lp-value">${idrBoth(lpTvl)}</div></div><div class="muted">Fees belum diklaim <div class="lp-value">${idrBoth(lpFees)}</div></div></div>`;
    if (rows.length === 0) {
      body = head + '<div class="empty">Tidak ada posisi LP pada filter ini. Token wallet ditampilkan di Daftar Aset di atas.</div>';
    } else {
      const desktop = isDesktop();
      const entries = rows.map((p) => {
        const pool = `<div class="lp-pool-label"><strong>${escHtml(p.pair || p.pool_address.slice(0, 8))}</strong>${lpRangeChip(p.in_range)}</div>`;
        const protocol = `<span class="type-chip">${escHtml(p.protocol)}</span>`;
        const chain = `<span class="chain-badge">${escHtml(chainLabel(p.chain_id))}</span>`;
        const wallet = walletChipFor(p.wallet_id);
        if (desktop) {
          return `<tr><td>${pool}</td><td>${protocol}</td><td>${chain}</td><td>${wallet}</td>
            <td style="text-align:right">${idrBoth(p.position_value_usd)}</td><td style="text-align:right">${idrBoth(p.unclaimed_fees_usd)}</td><td style="text-align:right">${idrBoth(p.pool_tvl_usd)}</td></tr>`;
        }
        return `<div class="card">${pool}<div class="lp-position-meta">${protocol}${chain}${wallet}</div>
          <div class="lp-nums"><div><span class="eyebrow">Fees belum diklaim</span><div class="lp-value">${idrBoth(p.unclaimed_fees_usd)}</div></div>
          <div><span class="eyebrow">TVL posisi</span><div class="lp-value">${idrBoth(p.position_value_usd)}</div></div><div><span class="eyebrow">TVL pool</span><div class="lp-value">${idrBoth(p.pool_tvl_usd)}</div></div></div></div>`;
      }).join('');
      body = head + (desktop
        ? `<div class="tbl-wrap"><table class="data fixed"><thead><tr><th>Pool</th><th>Protokol</th><th>Chain</th><th>Wallet</th><th class="sortable" data-lpsort="tvl" style="text-align:right">TVL posisi${arrow('tvl')}</th><th class="sortable" data-lpsort="fees" style="text-align:right">Fees${arrow('fees')}</th><th class="sortable" data-lpsort="pool" style="text-align:right">TVL pool${arrow('pool')}</th></tr></thead><tbody>${entries}</tbody></table></div>`
        : `<div class="lp-positions">${entries}</div>`);
    }
  }

  const status = `<details class="card sync-summary" data-panel="sync">
    <summary><span class="sync-summary-title"><strong>Status data</strong>${badge}${evmSlow}</span><span class="detail-toggle" aria-hidden="true">⌄</span></summary>
    <div class="sync-detail">${debankWarn ? `<p>${escHtml(debankWarn)}</p>` : ''}
      ${providerWarns.length ? `<ul>${providerWarns.map((w) => `<li>${escHtml(w)}</li>`).join('')}</ul>` : health.mode === 'live' ? '<p>Provider yang aktif berhasil diperbarui.</p>' : '<p>Sebagian data tertunda. Snapshot terakhir tetap ditampilkan.</p>'}
      ${debankProj ? `<p>${escHtml(debankProj)}</p>` : ''}<a href="#/akun">Rincian per wallet ↗</a></div>
  </details>`;
  const monitor = renderDlmmMonitor(dlmm, walletChipFor);
  return { content: `<div class="card lp-section"><div class="section-header"><h2 class="section-heading">Posisi LP</h2><span class="muted">Nilai posisi + fees, dihitung sekali</span></div><div style="margin-top:12px">${body}</div></div>${monitor}`, status, count: lpSummary.count };
}

function lpRangeChip(inRange: boolean | number | null): string {
  if (inRange === null) return '';
  return `<span class="range-chip ${inRange ? 'in' : 'out'}">${inRange ? 'Dalam rentang' : 'Di luar rentang'}</span>`;
}

const dlmmPercent = new Intl.NumberFormat('id-ID', {
  style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2,
});
const dlmmPrice = new Intl.NumberFormat('id-ID', { maximumSignificantDigits: 7 });
const dlmmSmallPrice = new Intl.NumberFormat('id-ID', { notation: 'scientific', maximumSignificantDigits: 5 });

function renderDlmmPriceRange(
  position: DlmmWalletSnapshot['positions'][number], tokens: [string, string],
): string {
  const range = dlmmPriceRange(position);
  const inverse = dlmmPriceRange(position, true);
  if (!range || !inverse) return '<p class="dlmm-range-empty muted">Price Range · N/A · Menunggu data harga</p>';

  const view = (data: NonNullable<typeof range>, base: string, quote: string, side: string): string => {
    const { lower, upper, active, direction, lowerPct, upperPct } = data;
    const status = direction === 'inside' ? '' : `<span class="range-chip out">Keluar Rentang ${direction === 'below' ? '← Bawah' : 'Atas →'}</span>`;
    return `<div class="dlmm-range-view ${side}">
      <div class="dlmm-range-meta"><span class="muted">${escHtml(quote)} per ${escHtml(base)}</span>${status}</div>
      <div class="dlmm-range-track" aria-hidden="true" style="--lower:${lower}%;--upper:${upper}%;--active:${active}%">
        <span class="dlmm-range-fill"></span><span class="dlmm-range-marker"></span>
      </div>
      <dl class="dlmm-range-prices">${data.prices.map((price, i) => `<div>
        <dt>${['Minimum', 'Harga aktif', 'Maksimum'][i]}</dt>
        <dd>${(price < 0.000001 || price >= 1e9 ? dlmmSmallPrice : dlmmPrice).format(price)}</dd>
        ${i === 1 ? '' : `<dd class="muted">${dlmmPercent.format((i === 0 ? lowerPct : upperPct) / 100)}</dd>`}
      </div>`).join('')}</dl>
    </div>`;
  };
  const id = `dlmm-quote-${escAttr(position.position_address)}`;
  return `<details class="dlmm-range" data-panel="${id}"><summary>Price Range</summary>
    <input id="${id}" class="dlmm-range-reverse" type="checkbox"><label for="${id}">Balik pasangan</label>
    ${view(range, tokens[0], tokens[1], 'direct')}${view(inverse, tokens[1], tokens[0], 'inverse')}
  </details>`;
}

function renderDlmmMonitor(snapshots: DlmmWalletSnapshot[], walletChipFor: (id: number) => string): string {
  if (!snapshots.length) return '';
  const labels = { pending: 'Menunggu sinkronisasi', unavailable: 'Data belum tersedia', ready: 'Tersinkron', stale: 'Data tertunda' };
  const statusStyles = { pending: '', unavailable: 'out', ready: 'in', stale: 'warn' };
  return `<section class="card dlmm-monitor" aria-labelledby="dlmm-monitor-title">
    <h2 class="section-heading" id="dlmm-monitor-title">Pemantauan Meteora DLMM</h2>
    ${snapshots.map((snapshot) => `<div id="dlmm-wallet-${snapshot.wallet_id}" class="dlmm-wallet">
      <div class="dlmm-wallet-meta">${walletChipFor(snapshot.wallet_id)}<span class="range-chip ${statusStyles[snapshot.state]}">${labels[snapshot.state]}</span>
        ${snapshot.synced_at ? `<time class="muted" datetime="${escAttr(snapshot.synced_at)}">${escHtml(fmtTransactionDate(snapshot.synced_at))}</time>` : ''}</div>
      ${snapshot.positions.length ? snapshot.positions.map((position) => {
        const x = `${position.token_x_mint.slice(0, 6)}…`;
        const y = `${position.token_y_mint.slice(0, 6)}…`;
        const tokens = position.pair?.split('/') ?? [];
        const fees = isPrivat() ? '•••' : `<span>${escHtml(position.fee_x)} <abbr title="${escAttr(position.token_x_mint)}">${escHtml(tokens[0] || x)}</abbr></span>
          <span>${escHtml(position.fee_y)} <abbr title="${escAttr(position.token_y_mint)}">${escHtml(tokens[1] || y)}</abbr></span>`;
        return `<article id="dlmm-${snapshot.wallet_id}-${escAttr(position.position_address)}" class="card dlmm-position">
          <div class="dlmm-position-heading"><h3>${escHtml(position.pair || `${x}/${y}`)}</h3>${lpRangeChip(position.in_range)}</div>
          <a class="text-link" href="https://solscan.io/account/${encodeURIComponent(position.position_address)}" target="_blank" rel="noopener noreferrer" title="${escAttr(position.position_address)}">Posisi ${escHtml(position.position_address.slice(0, 8))}…${escHtml(position.position_address.slice(-6))} ↗</a>
          <dl class="dlmm-stats"><div><dt class="eyebrow">Rentang bin</dt><dd>${position.lower_bin} hingga ${position.upper_bin}</dd></div>
          <div><dt class="eyebrow">Bin aktif</dt><dd>${position.active_bin}</dd></div>
          <div class="dlmm-fees"><dt class="eyebrow">Fees belum diklaim</dt><dd>${fees}</dd></div></dl>
          ${renderDlmmPriceRange(position, [tokens[0] || x, tokens[1] || y])}</article>`;
      }).join('') : snapshot.state === 'ready' ? '<p class="muted">Tidak ada posisi DLMM terbuka.</p>' : '<p class="muted">Price Range · N/A</p>'}
    </div>`).join('')}
  </section>`;
}
