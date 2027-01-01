import { lpNumber, lpRecord, lpRows, type LpRecord } from '../../shared/lpCenter.js';
import { mintLabel, scannerAddress, scannerFrames, screeningBounds, screeningRanges, screeningSorts, type ScannerFrame } from '../../shared/screening.js';
import { icons } from '../components/icons.js';
import { openModal } from '../components/modal.js';
import { api, isApiReadPaused } from '../lib/api.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { chartRows, chartPrice, mountTradingChart } from '../lib/screenChart.js';
import { openAlertSettings } from './lpAlerts.js';

const apiPath = '/api/lp-screening';
const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Makassar' });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 });
const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
function format(value: unknown, formatter = number) {
  const n = lpNumber(value);
  return n === null ? 'N/A' : formatter.format(n);
}
function when(value: unknown) {
  const n = lpNumber(value);
  return n !== null && n > 0 && n < 8.64e12 ? date.format(n * 1000) + ' WITA' : 'N/A';
}
function signed(value: unknown) {
  const n = lpNumber(value);
  return n === null ? 'N/A' : `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
}
function unit(pool: LpRecord) { return typeof pool.quoteMint === 'string' ? mintLabel(pool.quoteMint) : 'N/A'; }
function pair(pool: LpRecord) {
  if (typeof pool.name === 'string' && pool.name) {
    const sides = pool.name.split(/\s*[-/]\s*/);
    return sides.length === 2 && pool.inverted === true ? sides.reverse().join(' / ') : pool.name.replace('/', ' / ');
  }
  return typeof pool.baseMint === 'string' ? `${mintLabel(pool.baseMint)} / ${unit(pool)}` : 'Pool';
}
function info(entries: [string, string][]) {
  return `<dl class="lp-center-stats">${entries.map(([label, value]) =>
    `<div><dt>${escHtml(label)}</dt><dd>${escHtml(value)}</dd></div>`).join('')}</dl>`;
}
const button = (name: string, key: string, selected: boolean) =>
  `<button data-${name}="${escAttr(key)}" aria-pressed="${selected}">${escHtml(key)}</button>`;
const sourceLabel = (value: unknown) => ({
  ok: 'Tersedia', empty: 'Kosong', pending: 'Menunggu data', unsupported: 'Tidak didukung',
  timeout: 'Timeout', auth_error: 'Autentikasi gagal', stale: 'Tertunda', unavailable: 'Tidak tersedia',
  rate_limited: 'Dibatasi penyedia', not_found: 'Pool tidak ditemukan',
}[String(value)] ?? '');
const stateLabel = (state: unknown) => state === 'live' ? 'Live' : state === 'cache' ? 'Cache' : state === 'stale' ? 'Data terakhir' : 'Tidak tersedia';

async function read(path: string) {
  const response = lpRecord(await api.get(path));
  return isApiReadPaused() && response.value ? { ...response, state: 'stale' } : response;
}

export function mountScreening(host: HTMLElement, initialPool?: string, initialFrame?: string, wallet?: string) {
  const deepFrame = scannerFrames.find(key => key === initialFrame);
  let frame: ScannerFrame = deepFrame ?? '1h';
  let mode = 'limit-order', filter = 'near', sort = 'distance', offset = 0, security = 'any', product = 'all';
  let proximity = 5, serial = 0, total = 0, nextOffset: number | null = null;
  const presets = { 'high-volume': 'Top Volume', early: 'Early Coins', 'low-cap': 'Low Cap', all: 'Semua',
    watchlist: 'Watchlist', positions: 'Posisi aktif', orders: 'Order aktif', custom: 'Custom' };
  const savedKey = 'fintrack-screening-filters';
  let criteria = new URLSearchParams(localStorage.getItem(savedKey) ?? '');
  if (scannerFrames.some(key => key === criteria.get('timeframe'))) frame = deepFrame ?? criteria.get('timeframe') as ScannerFrame;
  if (criteria.get('sort') && Object.hasOwn(screeningSorts, criteria.get('sort')!)) sort = criteria.get('sort')!;
  product = criteria.get('product') || 'all';
  security = criteria.get('security') || 'any';
  proximity = Number(criteria.get('nearPct') ?? 5);
  const activeCount = () => [...criteria.keys()].filter(key => screeningBounds.includes(key) || key === 'quote').length +
    Number(product !== 'all') + Number(security !== 'any') + Number(criteria.get('category') != null && criteria.get('category') !== 'all');
  host.innerHTML = `<section class="scan-stack"><div class="between"><h2>Screening</h2><div class="lp-sheet-actions">
    <button class="btn-ghost lp-icon" data-scan-refresh aria-label="Segarkan screening">${icons.refresh}</button><button data-scan-settings>Filter</button></div></div>
    <div class="lp-center-controls" data-modes></div><div data-results aria-live="polite"></div><small data-coverage class="muted" role="status"></small></section>`;
  const results = host.querySelector<HTMLElement>('[data-results]')!;
  const modes = host.querySelector<HTMLElement>('[data-modes]')!;
  const filterLabels = { near: 'Dekat', support: 'Support', new: 'Baru', all: 'Semua' };
  const sorts = screeningSorts;
  async function load() {
    const id = ++serial;
    modes.innerHTML = `<button data-mode="dlmm" aria-pressed="${mode === 'dlmm'}">DLMM</button>
      <button data-mode="limit-order" aria-pressed="${mode === 'limit-order'}">Limit Order</button>`;
    results.setAttribute('aria-busy', 'true');
    if (!results.childElementCount) results.textContent = 'Memuat ScreeningLP…';
    try {
      const search = new URLSearchParams(criteria);
      Object.entries({ mode, filter, sort, timeframe: frame, nearPct: String(proximity), offset: String(offset), security, product })
        .forEach(([key, value]) => search.set(key, value));
      const reply = await read(apiPath + '?' + search);
      if (id !== serial || !host.isConnected) return;
      const value = lpRecord(reply.value);
      const rows = lpRows(value.data);
      total = lpNumber(value.total) ?? 0;
      nextOffset = Object.hasOwn(value, 'nextOffset') ? lpNumber(value.nextOffset) : offset + 25 < total ? offset + 25 : null;
      host.querySelector('[data-scan-settings]')!.textContent = activeCount() ? 'Filter · ' + activeCount() : 'Filter';
      results.innerHTML = `<div class="scan-stack">
        <div class="card scan-support"><span class="muted">Supertrend · ${frame}</span><strong>${format(value.nearTotal)} dekat support</strong>
          <small>${stateLabel(reply.state)}${value.asOf ? ' · ' + when(value.asOf) : ''}</small></div>
        <div class="lp-center-controls scan-filters">${Object.entries(filterLabels).map(([key, label]) =>
          `<button data-filter="${key}" aria-pressed="${filter === key}">${label}</button>`).join('')}
          <select aria-label="Timeframe screening" data-frame>${scannerFrames.map(key => `<option ${key === frame ? 'selected' : ''}>${key}</option>`).join('')}</select></div>
        <label class="scan-sort">Urutkan <select data-sort>${Object.entries(sorts).map(([key, label]) =>
          `<option value="${key}" ${sort === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <small class="muted">${reply.value ? format(total) + ' hasil · ' + (rows.length ? (offset + 1) + '–' + (offset + rows.length) : '0') + ' · Katalog ScreeningLP' : ''}</small><div class="card scan-list"><div class="scan-grid scan-list-head"><span>Pool / MC</span><span>Support</span><span>Jarak</span></div>
          ${rows.map(row => {
            const pool = lpRecord(row.pool), trend = lpRecord(row.scanner);
            if (typeof pool.address !== 'string' || !scannerAddress.test(pool.address)) return '';
            return `<button class="scan-grid scan-row" data-pool="${escAttr(pool.address)}" data-pair="${escAttr(pair(pool))}">
              <span><strong>${escHtml(pair(pool))}</strong><small>${format(pool.marketCapUsd, usd)} · ${pool.product === 'dlmm-pro' ? 'Pro' : 'DLMM'}</small></span>
              <span>${chartPrice(trend.support)}<small>${escHtml(unit(pool))} · ${frame}</small></span>
              <span><strong class="${trend.validSupport === true ? 'scan-positive' : ''}">${signed(trend.distancePct)}</strong>
              <small>${reply.state === 'stale' || trend.fresh !== true ? 'Tertunda' : format(sort === 'liquidity' ? pool.activeLiquidityUsd : pool.tvlUsd, usd)}</small></span></button>`;
          }).join('') || `<p class="empty muted">${reply.reason === 'unconfigured' ? 'ScreeningLP belum dikonfigurasi.' :
            reply.value ? 'Tidak ada pool untuk filter ini.' : 'ScreeningLP belum dapat dihubungi.'}</p>`}
        </div><div class="lp-center-controls">${offset ? '<button data-page="-25">Sebelumnya</button>' : ''}
          ${nextOffset !== null ? '<button data-page="25">Berikutnya</button>' : ''}</div></div>`;
    } catch {
      if (id === serial) results.textContent = 'ScreeningLP belum dapat dihubungi.';
    } finally { if (id === serial) results.removeAttribute('aria-busy'); }
  }
  host.onchange = event => {
    const target = event.target as HTMLSelectElement;
    if (target.matches('[data-frame]')) frame = target.value as ScannerFrame;
    if (target.matches('[data-sort]')) sort = target.value;
    offset = 0;
    void load();
  };
  host.onclick = event => {
    const target = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!target) return;
    const data = target.dataset;
    if (data.pool) {
      target.focus({ preventScroll: true });
      openPool(data.pool, data.pair ?? 'Pool', frame);
      return;
    }
    if (data.scanSettings !== undefined) {
      const opts = (values: Record<string, string>, selected: string | null) => Object.entries(values).map(([key, label]) =>
        `<option value="${key}" ${key === selected ? 'selected' : ''}>${label}</option>`).join('');
      const category = criteria.get('category') ?? 'all';
      const modal = openModal('Filter screening', `<form class="scan-stack">
        <div class="scan-form-grid">
          <label>Preset<select name="category">${opts(presets, category)}</select></label>
          <label>Protokol<select name="product">${opts({ all: 'Semua', dlmm: 'DLMM', 'dlmm-pro': 'DLMM Pro' }, product)}</select></label>
          <label>Kuotasi<select name="quote">${opts({ '': 'Semua', SOL: 'SOL', USDC: 'USDC', USDT: 'USDT' }, criteria.get('quote'))}</select></label>
          <label>Timeframe<select name="timeframe">${opts(Object.fromEntries(scannerFrames.map(key => [key, key])), frame)}</select></label>
          <label>Jendela aktivitas<select name="activityWindow">${opts({ '5m': '5m', '1h': '1h', '6h': '6h', '24h': '24h' }, criteria.get('activityWindow') ?? '24h')}</select></label>
          <label>Urutan<select name="sortDirection">${opts({ '': 'Default', asc: 'Menaik', desc: 'Menurun' }, criteria.get('sortDirection'))}</select></label>
          <label>Jarak maksimum ke support (%)<input name="nearPct" type="number" min="0" max="25" step="any" value="${proximity}" required></label>
        </div>
        <label><input name="security" type="checkbox" ${security === 'any' ? '' : 'checked'}> Saring menurut authority, konsentrasi dan lock</label>
        <details><summary>Rentang metrik</summary><div class="scan-stack">${Object.entries(screeningRanges).map(([suffix, label]) => `<div><strong>${label}</strong><div class="scan-form-grid">${['min', 'max'].map(bound => `<label>${bound === 'min' ? 'Min' : 'Maks'}<input name="${bound + suffix}" type="number" min="0" max="1000000000000000" step="any" value="${escAttr(criteria.get(bound + suffix) ?? '')}"></label>`).join('')}</div></div>`).join('')} </div></details>
        <p data-filter-status role="status"></p><div class="lp-center-controls"><button type="button" data-reset>Reset</button>
        <button class="btn-primary">Terapkan</button><button class="btn-primary" name="save">Simpan &amp; terapkan</button></div></form>`);
      const form = modal.el.querySelector<HTMLFormElement>('form')!;
      form.querySelector<HTMLButtonElement>('[data-reset]')!.onclick = () => {
        localStorage.removeItem(savedKey);
        criteria = new URLSearchParams();
        proximity = 5; product = 'all'; security = 'any'; offset = 0;
        frame = '1h'; filter = 'all'; sort = 'volume';
        modal.close();
        void load();
      };
      form.onsubmit = event => {
        event.preventDefault();
        const options = new FormData(form);
        for (const key of Object.keys(screeningRanges)) {
          const min = options.get('min' + key), max = options.get('max' + key);
          if (min && max && Number(min) > Number(max)) {
            form.querySelector('[data-filter-status]')!.textContent = 'Min harus ≤ maks · ' + screeningRanges[key as keyof typeof screeningRanges];
            return;
          }
        }
        proximity = Number(options.get('nearPct'));
        product = String(options.get('product'));
        security = options.has('security') ? 'authority-and-lock' : 'any';
        frame = options.get('timeframe') as ScannerFrame;
        criteria = new URLSearchParams();
        for (const [key, value] of options) if (value && key !== 'security') criteria.set(key, String(value));
        const selected = criteria.get('category');
        if (selected !== category) {
          filter = 'all';
          sort = selected === 'early' ? 'newest' : selected === 'low-cap' ? 'marketCap' : 'volume';
          if (selected === 'low-cap' && !criteria.has('sortDirection')) criteria.set('sortDirection', 'asc');
        }
        if (selected === 'custom') criteria.set('category', 'all');
        criteria.set('security', security);
        criteria.set('sort', sort);
        if ((event.submitter as HTMLButtonElement | null)?.name === 'save') localStorage.setItem(savedKey, String(criteria));
        offset = 0;
        modal.close();
        void load();
      };
      return;
    }
    if (data.mode) { mode = data.mode; filter = mode === 'dlmm' ? 'all' : 'near'; sort = mode === 'dlmm' ? 'volume' : 'distance'; offset = 0; }
    else if (data.filter) { filter = data.filter; offset = 0; }
    else if (data.page) offset = Math.min(Math.max(0, total - 1), Math.max(0, (Number(data.page) > 0 ? nextOffset ?? offset : offset - 25)));
    else if (data.scanRefresh === undefined) return;
    void load();
  };
  void load();
  if (wallet) void api.put(apiPath + '/wallet', { wallet }).catch(() => undefined);
  void read(apiPath + '/coverage').then(reply => {
    if (!host.isConnected) return;
    const data = lpRecord(reply.value), health = lpRecord(data.worker), detail = lpRecord(data.portfolio);
    const active = lpNumber(health.activePools), pending = lpNumber(health.backlog);
    const notes = [active === null ? '' : format(active) + ' pool dipantau',
      pending === null ? '' : format(pending) + ' menunggu pemindaian',
      detail.truncated === true ? 'Cakupan wallet sebagian' : '',
      reply.state === 'stale' || data.healthy === false ? 'Pemindai tertunda' : ''].filter(Boolean);
    host.querySelector('[data-coverage]')!.textContent = notes.join(' · ');
  }).catch(() => undefined);
  if (initialPool && scannerAddress.test(initialPool)) openPool(initialPool, 'Detail pool', frame);
}

export function openPool(address: string, title: string, initial: ScannerFrame) {
  let frame = initial, interval = '1h', tab = 'Aktivitas', scope = 'pool';
  let summary: LpRecord = {}, meta: LpRecord = {}, status: unknown;
  let watch = false, serial = 0, tabSerial = 0;
  let history: LpRecord[] = [], nextBefore: number | null = null, loadingOlder = false;
  const options = { volume: true, trend: true, log: false };
  let priceView = 'quote';
  const extra = new Map<string, LpRecord>();
  const modal = openModal(title, `<section class="scan-stack"><div data-pool-header></div>
    <div class="card scan-chart-card"><div class="scan-chart-tools" data-chart-tools></div><div data-chart-settings hidden></div>
      <div data-candle-surface tabindex="0" aria-label="Grafik harga. Gunakan panah untuk menggeser dan tombol plus atau minus untuk zoom."></div>
      <small data-crosshair class="muted"></small><small data-series-note class="muted"></small><div class="between scan-context" data-signal></div></div>
    <div class="lp-center-metrics" data-pool-metrics></div>
    <div class="lp-center-controls" data-detail-tabs></div><div data-tab-content></div><p class="muted" role="status" data-pool-status></p>
    <div class="lp-center-controls" data-pool-actions></div></section>`, { sheet: true, refresh: () => { extra.clear(); void load(); void loadTab(); } });
  const element = (name: string) => modal.el.querySelector<HTMLElement>(`[data-${name}]`)!;
  const surface = element('candle-surface');
  const source = apiPath + '/' + address + '/';
  const chart = mountTradingChart(surface, element('crosshair'), () => void older());
  const dialog = modal.el.closest('dialog')!;
  dialog.addEventListener('close', () => chart.destroy(), { once: true });
  const candles = () => lpRecord(summary.candles);
  const indicator = () => lpRecord(summary.indicator);
  const signal = () => lpRecord(summary.scanner);
  const quote = () => unit(meta);
  function drawChart(preserve = true) {
    const data = priceView === 'quote' ? chartRows(history, candles().current, indicator().data, frame) : [];
    chart.set(data, frame, quote(), priceView === 'quote' ? lpNumber(signal().price) : null, options, preserve);
    const freshness = [sourceLabel(candles().status), sourceLabel(candles().upstreamStatus)].filter(Boolean);
    element('series-note').textContent = priceView === 'usd' ? 'OHLCV historis dalam USD tidak tersedia.' :
      data.length ? 'Meteora · Kuotasi pool · Volume USD · WITA' + (data.at(-1)?.live ? ' · Candle abu-abu sementara' : ' · Candle tertutup') + (freshness.length ? ' · ' + [...new Set(freshness)].join(' / ') : '') :
        'Riwayat candle N/A.';
  }
  async function older() {
    const before = nextBefore;
    if (loadingOlder || before === null) return;
    loadingOlder = true;
    const ticket = serial;
    const params = new URLSearchParams({ timeframe: frame, before: String(before) });
    try {
      const reply = await read(source + 'summary?' + params);
      if (ticket !== serial || !modal.el.isConnected) return;
      const value = lpRecord(reply.value);
      const page = lpRecord(value.candles);
      if (!value.pool || reply.state === 'stale') throw new Error('History unavailable');
      const entries = lpRows(page.data).filter(row => (lpNumber(row.time) ?? Infinity) < before);
      const cursor = lpNumber(page.nextBefore);
      nextBefore = entries.length && cursor !== null && cursor < before ? cursor : null;
      history = [...entries, ...history];
      if (entries.length) drawChart();
    } catch {
      if (ticket === serial) element('series-note').textContent = 'Riwayat sebelumnya belum tersedia. Geser lagi untuk mencoba.';
    } finally { if (ticket === serial) loadingOlder = false; }
  }
  function draw() {
    const heading = modal.el.closest('dialog')?.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    if (heading && meta.address) heading.textContent = pair(meta);
    const st = signal();
    const change = lpNumber(summary.poolChange24hPct);
    element('pool-header').innerHTML = `<div class="between wrap"><strong class="scan-hero-price">${chartPrice(st.price)} <small>${escHtml(quote())}</small></strong>
      <span class="${change === null ? 'muted' : change < 0 ? 'scan-negative' : 'scan-positive'}">${signed(change)} · 24j</span></div>
      <div class="between wrap muted"><span>${lpNumber(summary.priceUsd) === null ? 'USD N/A' : '≈ $' + chartPrice(summary.priceUsd) + ' · ' + escHtml(summary.usdSource ?? 'Jupiter')}</span>
      <small>${stateLabel(status)}${st.fresh === false ? ' · Tertunda' : ''} · ${when(st.priceObservedAt)}</small></div>`;
    element('chart-tools').innerHTML = `${scannerFrames.map(key => button('chart-frame', key, frame === key)).join('')}
      <button data-chart-trend aria-pressed="${options.trend}" title="Supertrend">ST</button>
      <button data-chart-options aria-expanded="${!element('chart-settings').hidden}" aria-label="Pengaturan chart">⚙</button>
      <button data-chart-full aria-pressed="${dialog.classList.contains('scan-fullscreen')}" aria-label="Layar penuh">⛶</button>`;
    element('chart-settings').innerHTML = `<label><input type="checkbox" data-chart-volume ${options.volume ? 'checked' : ''}> Volume</label>
      <label><input type="checkbox" data-chart-log ${options.log ? 'checked' : ''}> Log</label>
      <select data-chart-price aria-label="Satuan harga"><option value="quote">${escHtml(quote())}</option><option value="usd" ${priceView === 'usd' ? 'selected' : ''}>USD</option></select>`;
    const dir = st.direction === 'bullish' ? 'Bullish' : st.direction === 'bearish' ? 'Bearish' : 'N/A';
    element('signal').innerHTML = `<span>Supertrend (${format(indicator().atrLength)}, ${format(indicator().multiplier)})</span>
      <strong class="${st.direction === 'bearish' ? 'scan-negative' : 'scan-positive'}">${dir} · ${signed(st.levelDistancePct ?? st.distancePct)} ${st.direction === 'bearish' ? 'ke resistance' : 'ke support'}</strong>`;
    element('pool-metrics').innerHTML = [
      ['Market cap', format(meta.marketCapUsd, usd)], ['Likuiditas pool', format(meta.activeLiquidityUsd, usd)], ['Holder', format(meta.holderCount)],
    ].map(([label, value]) => `<section class="card"><span class="muted">${label}</span><strong>${value}</strong></section>`).join('');
    element('detail-tabs').innerHTML = ['Aktivitas', 'Holder', 'Supertrend'].map(key => button('detail-tab', key, tab === key)).join('');
    element('pool-actions').innerHTML = `<button data-watch aria-pressed="${watch}">${watch ? '✓ Dipantau' : '☆ Pantau'}</button><button data-create-alert>Buat alert</button>
      ${['dlmm', 'dlmm-pro'].includes(String(meta.product)) ? `<a href="https://app.meteora.ag/${meta.product}/${address}" target="_blank" rel="noopener noreferrer">Buka di Meteora ↗</a>` : ''}`;
  }
  function renderTab() {
    let content = '';
    if (tab === 'Aktivitas') {
      const data = extra.get('activity') ?? {};
      const row = lpRecord(lpRecord(data[scope])[interval]);
      const buy = lpNumber(row.buyVolumeUsd), sell = lpNumber(row.sellVolumeUsd);
      const bar = buy !== null && sell !== null && buy >= 0 && sell >= 0 && buy + sell > 0 ? buy / (buy + sell) * 100 : null;
      content = `<div class="card scan-stack"><div class="between wrap"><div><small class="muted">Volume · ${interval}</small><h2>${format(row.volumeUsd, usd)}</h2></div>
        <div class="lp-center-controls">${['5m', '1h', '6h', '24h'].map(key => button('activity-window', key, interval === key)).join('')}</div></div>
        <div class="lp-center-controls">${[['pool', 'Pool · Meteora'], ['token', 'Token · Jupiter']].map(([key, label]) =>
          `<button data-activity-scope="${key}" aria-pressed="${scope === key}">${label}</button>`).join('')}</div>
        <div class="between"><span class="scan-positive">Beli · ${format(buy, usd)}</span><span class="scan-negative">${format(sell, usd)} · Jual</span></div>
        ${bar === null ? '' : `<div class="scan-split" role="img" aria-label="${bar.toFixed(1)}% volume beli" style="--buy:${bar}%"></div>`}
        <div class="between muted"><small>${format(row.buyCount)} beli</small><small>${format(row.sellCount)} jual</small></div>
        ${info([['Trader unik', format(row.uniqueTraders)], ['Swap', format(row.swapCount)], ['Volume organik', format(row.organicVolumeUsd, usd)],
          ['Skor organik', scope === 'token' ? format(data.tokenOrganicScore) : 'N/A']])}
        <small class="muted">${escHtml([sourceLabel(scope === 'pool' ? row.status : data.tokenStatus), sourceLabel(scope === 'pool' ? row.upstreamStatus : data.tokenUpstreamStatus)].filter(Boolean).join(' · '))}</small>
        <small class="muted">${scope === 'pool' ? 'Meteora · Pool · ' + when(row.windowEndAt ?? row.observedAt) : 'Jupiter · Token · ' +
          when(typeof data.tokenUpdatedAt === 'string' ? Date.parse(data.tokenUpdatedAt) / 1000 : null)}</small></div>`;
    } else if (tab === 'Holder') {
      const data = extra.get('holders') ?? {}, sec = lpRecord(data.security);
      const answer = (value: unknown) => value === true ? 'Ya' : value === false ? 'Tidak' : 'N/A';
      content = `<div class="card scan-stack">${info([['Holder', format(data.holderCount)], ['Konsentrasi holder teratas', signed(sec.topHoldersPct).replace('+', '')],
        ['Saldo developer', signed(sec.devBalancePct).replace('+', '')], ['LP terkunci permanen', signed(sec.permanentlyLockedPct).replace('+', '')],
        ['Mint authority dicabut', answer(sec.mintAuthorityDisabled)], ['Freeze authority dicabut', answer(sec.freezeAuthorityDisabled)],
        ['Token terverifikasi', answer(sec.verified)], ['Tanda mencurigakan', answer(sec.suspicious)],
        ['Simulasi jual', answer(sec.sellSimulation)], ['Deployer dump', answer(sec.deployerDumped)], ['Rug Risk Score', format(sec.rugRiskScore)]])}
        <small class="muted">Jupiter · Audit token dan konsentrasi holder. Meteora · Lock pool.</small></div>`;
    } else {
      content = `<div class="card scan-stack">${scannerFrames.map(key => {
        const st = lpRecord(lpRecord(summary.trends)[key]);
        return `<div class="between wrap scan-trend-row"><strong>${key}</strong><span>${st.direction === 'bullish' ?
          'Bullish · ' + chartPrice(st.support) : st.direction === 'bearish' ? 'Bearish · ' + chartPrice(st.resistance) : 'N/A'} ${escHtml(quote())}</span>
          <span>${st.fresh === true ? signed(st.distancePct) : 'Tertunda'}</span><small class="muted">${when(st.confirmedAt)}</small></div>`;
      }).join('')}<small class="muted">ScreeningLP · Tren candle terkonfirmasi</small></div>`;
    }
    element('tab-content').innerHTML = content;
    element('detail-tabs').querySelectorAll<HTMLButtonElement>('[data-detail-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.detailTab === tab)));
  }
  async function load(reset = false) {
    const ticket = ++serial;
    const params = new URLSearchParams({ timeframe: frame });
    loadingOlder = false;
    element('pool-status').textContent = 'Memuat detail…';
    try {
      const reply = await read(source + 'summary?' + params);
      if (ticket !== serial || !modal.el.isConnected) return;
      const value = lpRecord(reply.value);
      if (value.pool) {
        summary = value;
        meta = lpRecord(value.pool);
        const page = lpRecord(value.candles);
        const batch = lpRows(page.data);
        const first = lpNumber(batch[0]?.time);
        const retained = reset || first === null ? [] : history.filter(row => (lpNumber(row.time) ?? Infinity) < first);
        history = [...retained, ...batch];
        if (!retained.length) nextBefore = lpNumber(page.nextBefore);
      }
      status = !value.pool && meta.address ? 'stale' : reply.state;
      draw();
      drawChart(!reset);
      renderTab();
      element('pool-status').textContent = value.pool ? '' : 'Detail pool tidak tersedia.';
    } catch {
      if (ticket === serial) element('pool-status').textContent = 'Detail pool tidak tersedia.';
    }
  }
  async function loadTab() {
    const key = tab === 'Aktivitas' ? 'activity' : tab === 'Holder' ? 'holders' : '';
    const ticket = ++tabSerial;
    renderTab();
    if (!key || extra.has(key)) return;
    try {
      const reply = await read(source + key);
      if (!modal.el.isConnected || ticket !== tabSerial) return;
      if (reply.value) extra.set(key, lpRecord(reply.value));
      renderTab();
      if (reply.state === 'stale' || !reply.value) element('tab-content').insertAdjacentHTML('beforeend', `<small class="muted">${stateLabel(reply.state)}</small>`);
    } catch { /* Missing fields stay N/A. */ }
  }
  modal.el.onchange = event => {
    const input = event.target as HTMLInputElement;
    if (input.matches('[data-chart-volume]')) options.volume = input.checked;
    else if (input.matches('[data-chart-log]')) options.log = input.checked;
    else if (input.matches('[data-chart-price]')) priceView = input.value;
    else return;
    drawChart();
  };
  modal.el.onclick = event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    const data = button.dataset;
    if (data.chartFrame && data.chartFrame !== frame) {
      frame = data.chartFrame as ScannerFrame;
      summary = {}; history = []; nextBefore = null;
      draw(); drawChart(false); void load(true);
    } else if (data.chartTrend !== undefined) {
      options.trend = !options.trend;
      button.setAttribute('aria-pressed', String(options.trend));
      drawChart();
    } else if (data.chartOptions !== undefined) {
      const settings = element('chart-settings');
      settings.hidden = !settings.hidden;
      button.setAttribute('aria-expanded', String(!settings.hidden));
    } else if (data.chartFull !== undefined) {
      button.setAttribute('aria-pressed', String(dialog.classList.toggle('scan-fullscreen')));
    }
    else if (data.detailTab) { tab = data.detailTab; void loadTab(); }
    else if (data.activityWindow) { interval = data.activityWindow; renderTab(); }
    else if (data.activityScope) { scope = data.activityScope; renderTab(); }
    else if (data.watch !== undefined || data.createAlert !== undefined) {
      const create = data.createAlert !== undefined;
      const next = create || !watch;
      button.disabled = true;
      void api.put('/api/lp-alerts/watch', { address, watch: next }).then(() => {
        watch = next;
        draw();
        if (create) { modal.close(); openAlertSettings('pool:' + address); }
      }).catch(error => { element('pool-status').textContent = (error as Error).message; }).finally(() => { button.disabled = false; });
    }
  };
  void api.get('/api/lp-alerts').then(result => {
    watch = lpRows(lpRecord(result).watches).some(item => item.address === address);
    if (modal.el.isConnected) draw();
  }).catch(() => undefined);
  draw();
  drawChart(false);
  void load(true);
  void loadTab();
}
