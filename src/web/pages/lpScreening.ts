import { lpNumber, lpRecord, lpRows, type LpRecord } from '../../shared/lpCenter.js';
import { mintLabel, scannerAddress, scannerFrames, type ScannerFrame } from '../../shared/screening.js';
import { icons } from '../components/icons.js';
import { openModal } from '../components/modal.js';
import { api, isApiReadPaused } from '../lib/api.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { chartRows, chartPrice, mountTradingChart } from '../lib/screenChart.js';
import { openAlertSettings } from './lpAlerts.js';
import { choices, defaultScreen, editScreen, periodLabel, reasonLabel, sortChoices, windows, type ScreenConfig, type ScreenMode } from './lpScreenFilters.js';

const apiPath = '/api/lp-screening';
const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Makassar' });
const usd = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', notation: 'compact', maximumFractionDigits: 2 });
const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 });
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
  return n === null ? 'N/A' : `${n > 0 ? '+' : ''}${number.format(n)}%`;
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
  retry: 'Coba lagi',
  rate_limited: 'Dibatasi penyedia', not_found: 'Pool tidak ditemukan',
}[String(value)] ?? '');
const stateLabel = (state: unknown) => state === 'live' ? 'Live' : state === 'cache' ? 'Cache' : state === 'stale' ? 'Data terakhir' : 'Tidak tersedia';

async function read(path: string) {
  const response = lpRecord(await api.get(path));
  return isApiReadPaused() && response.value ? { ...response, state: 'stale' } : response;
}

type ScreenState = {
  config: ScreenConfig; preset: string; window: keyof typeof windows;
  display: 'market' | 'ratio' | 'pool-usd' | 'pool-sol'; watchlist: boolean;
};

const discovery = apiPath + '/discovery';
const savedScreen = (mode: ScreenMode) => 'fintrack-screening-v2:' + mode;
const defaultState = (mode: ScreenMode): ScreenState => ({
  config: defaultScreen(mode), preset: 'semua', window: '1h', display: 'market', watchlist: false,
});
function restoreScreen(mode: ScreenMode): ScreenState {
  try {
    const saved = JSON.parse(localStorage.getItem(savedScreen(mode)) ?? 'null');
    if (saved?.config && Object.hasOwn(windows, saved.window)) return { ...defaultState(mode), ...saved };
  } catch { /* A previous local preference can be malformed. */ }
  return defaultState(mode);
}

function whaleBadges(value: unknown, address: string, stale: boolean) {
  const whale = lpRecord(value);
  const badges = [['favourite', 'Favourite Whale'], ['observed', 'Observed Whale']].map(([key, label]) => {
    const count = lpNumber(whale[key]);
    return count && count > 0 ? `<button class="scan-whale ${key}" data-whale="${address}" title="${label} · ${format(count)} wallet unik"
      aria-label="${label} · ${format(count)} wallet unik"><span>${label} · ${format(count)}</span></button>` : '';
  }).join('');
  const total = lpNumber(whale.total);
  if (badges) return `<div class="scan-badges">${badges}<small>${format(total)} unik${stale ? ' · Tertunda' : ''}</small></div>`;
  return '';
}

function feeText(value: unknown) {
  const fee = lpRecord(value);
  return fee.status === 'ok' && lpNumber(fee.value) !== null ?
    (fee.unit === 'USD' ? format(fee.value, usd) : format(fee.value) + ' SOL') : 'N/A';
}
function feeSource(value: unknown) {
  const fee = lpRecord(value);
  const source = fee.source === 'meteora_product_pools' ? 'Meteora' : fee.scope === 'token_gmgn_total_fees' ? 'GMGN' : 'Sumber N/A';
  return [source, fee.unit, typeof fee.period === 'string' ? periodLabel(fee.period) : 'Periode N/A',
    fee.equivalent === true ? 'Ekuivalen via Jupiter' : '', fee.status === 'stale' ? 'Tertunda' : ''].filter(Boolean).join(' · ');
}

function age(value: unknown) {
  const seconds = lpNumber(value);
  if (seconds === null) return 'N/A';
  if (seconds >= 86400) return format(Math.floor(seconds / 86400)) + 'h';
  if (seconds >= 3600) return format(Math.floor(seconds / 3600)) + 'j';
  return format(Math.floor(seconds / 60)) + 'm';
}

function whaleStatus(value: unknown) {
  return value === 'stale' ? 'Tertunda' : value === 'unknown' || !value ? 'Cakupan belum diketahui' :
    value === 'empty' ? 'Belum ada posisi aktif' : value === 'ok' ? 'Tersedia' : 'Tidak tersedia';
}
function openWhales(mode: ScreenMode, address: string) {
  const modal = openModal('Whale di pool', '<div role="status">Memuat Whale Radar…</div>', { sheet: true });
  void read(discovery + '/' + mode + '/' + address + '/whales').then(reply => {
    if (!modal.el.isConnected) return;
    const whales = lpRecord(lpRecord(reply.value).whales);
    modal.el.innerHTML = `<div class="scan-stack"><small class="muted">Whale Radar · ${reply.state === 'stale' ? 'Tertunda' : whaleStatus(whales.status)}
      · ${format(whales.total)} wallet unik · ${when(whales.observedAt)}</small>
      ${lpRows(whales.positions).filter(row => row.status === 'active' || row.status === 'stale').map(row =>
        `<article class="card scan-stack"><strong>${escHtml(row.alias ?? mintLabel(String(row.wallet ?? 'N/A')))}</strong>
        ${info([['Kategori', [row.favourite === true ? 'Favourite' : '', row.observed === true ? 'Observed' : ''].filter(Boolean).join(' / ')],
          ['Posisi dibuka', when(row.openedAt)], ['Nilai posisi', lpNumber(row.currentValueSol) === null ? 'N/A' : format(row.currentValueSol) + ' SOL'],
          ['Status', row.status === 'active' && reply.state !== 'stale' ? 'Aktif' : 'Observasi tertunda'],
          ['Range', row.inRange === true ? 'Dalam range' : row.inRange === false ? 'Di luar range' : 'N/A']])}</article>`).join('')}
    </div>`;
  }).catch(() => { if (modal.el.isConnected) modal.el.textContent = 'Whale Radar tidak tersedia.'; });
}

export function mountScreening(host: HTMLElement, initialPool?: string, initialFrame?: string, wallet?: string) {
  const deepFrame = scannerFrames.find(key => key === initialFrame);
  let mode: ScreenMode = initialPool ? 'limit-order' : 'dlmm';
  const states = { dlmm: restoreScreen('dlmm'), 'limit-order': restoreScreen('limit-order') };
  const state = () => states[mode];
  const config = () => state().config;
  const feeEvidence = new Map<string, number>();
  let capabilities: LpRecord = {}, health: LpRecord = {};
  let offset = 0, nextOffset: number | null = null, serial = 0;
  let whaleOffset = 0, expanded = false;
  let currentRows: LpRecord[] = [];
  const last = new Map<string, LpRecord>();
  const activeCount = () => Object.keys(config().ranges ?? {}).length + Object.keys(config().flags ?? {}).length +
    Number(Boolean(config().quote && config().quote !== 'all')) + Number(Boolean(config().product && config().product !== 'all')) +
    Number(Boolean(config().launchpad)) + Number(Boolean(config().minWhales)) +
    Number(Boolean(config().whale && config().whale !== 'all')) + Number(config().nearPct !== undefined) +
    Number(Boolean(config().trend && config().trend !== 'bullish'));
  const save = () => { try { localStorage.setItem(savedScreen(mode), JSON.stringify(state())); } catch { /* Browser storage is optional. */ } };
  host.innerHTML = `<section class="scan-stack scan-discovery">
    <div class="scan-segment scan-mode" data-modes aria-label="Mode screening"></div>
    <div data-hero></div><div data-controls></div>
    <div class="scan-results" data-results aria-live="polite"></div>
    <section class="card scan-whale-pools" data-whale-pools></section></section>`;
  const part = (name: string) => host.querySelector<HTMLElement>('[data-' + name + ']')!;
  const results = part('results');
  const pages = (previous: boolean, next: boolean, type: string) => previous || next ? `<div class="scan-pages">
    ${previous ? `<button data-${type}="prev">Sebelumnya</button>` : ''}
    ${next ? `<button data-${type}="next">Berikutnya</button>` : ''}</div>` : '';
  const discoveryViews = { 'high-volume': 'Trending', early: 'Baru', all: 'Semua', watchlist: 'Watchlist' };
  function controls() {
    const dlmm = mode === 'dlmm';
    part('modes').innerHTML = `<button data-mode="dlmm" aria-pressed="${dlmm}">DLMM</button>
      <button data-mode="limit-order" aria-pressed="${!dlmm}">Limit Order</button>`;
    const lane = state().watchlist ? 'watchlist' : config().lane ?? 'all';
    const sorts = sortChoices(capabilities, mode, state().window);
    const sort = config().sort;
    if (!Object.hasOwn(sorts, sort)) sorts[sort] = reasonLabel(sort);
    part('controls').innerHTML = `<div class="scan-stack">
      ${dlmm ? `<div class="scan-segment scan-lanes" aria-label="Kategori DLMM">${Object.entries(discoveryViews).map(([key, label]) =>
        `<button data-lane="${key}" aria-pressed="${lane === key}">${label}</button>`).join('')}</div>` : ''}
      <div class="scan-toolbar">
        ${dlmm ? `<select data-window aria-label="Periode volume">${choices(windows, state().window)}</select>` :
          `<select data-frame aria-label="Timeframe screening">${choices(Object.fromEntries(scannerFrames.map(key => [key, key])), config().timeframe)}</select>`}
        <select data-sort aria-label="Urutkan">${choices(sorts, sort)}</select>
        <button class="scan-direction" data-direction aria-label="Urutan ${config().direction.toUpperCase()}">${config().direction === 'asc' ? '↑' : '↓'}</button>
        <button class="scan-filter-trigger" data-scan-settings>${icons.filter} Filter${activeCount() ? ' (' + activeCount() + ')' : ''}</button>
      </div>
    </div>`;
  }
  const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit' });
  function renderHero(value: LpRecord, replyState: unknown) {
    const dlmm = mode === 'dlmm';
    const timestamp = lpNumber(value.asOf);
    const status = replyState === 'loading' ? 'Memuat' : health.healthy === false && (replyState === 'live' || replyState === 'cache') ?
      'Pemindai tertunda' : stateLabel(replyState);
    part('hero').innerHTML = `<div class="card scan-banner ${dlmm ? 'scan-banner-dlmm' : ''}">
      <span class="scan-banner-icon">${dlmm ? icons.layers : icons.chart}</span>
      <div><strong>${dlmm ? 'Screening DLMM' : 'Supertrend · ' + escHtml(config().timeframe ?? '1h')}</strong>
      <small>${format(value.total)} ${dlmm ? 'pool memenuhi filter' : 'pool dekat level ST'}</small></div>
      <button data-scan-refresh class="scan-banner-status" title="Segarkan screening">${status}${timestamp && timestamp > 0 && timestamp < 8.64e12 ? ' · ' + clock.format(timestamp * 1000) + ' WITA' : ''}</button></div>`;
  }
  function rowHtml(row: LpRecord, stale: boolean) {
    const pool = lpRecord(row.pool), metrics = lpRecord(row.metrics), trend = lpRecord(row.scanner);
    const address = pool.address;
    if (typeof address !== 'string' || !scannerAddress.test(address)) return '';
    const label = pair(pool), dlmm = mode === 'dlmm', period = state().window, display = state().display;
    const avatar = lpRecord(row.token).avatar;
    const ageValue = metrics.tokenAgeSec ?? metrics.poolAgeSec;
    const change = period === '24h' ? lpNumber(pool.tokenChange24hPct) : null;
    const fees = lpRecord(lpRecord(row.fees).pool);
    const fee = fees[display === 'pool-sol' ? 'sol' : 'usd'];
    const grade = (value: number | null) => value === null || value === 0 ? 'muted' : value < 0 ? 'scan-negative' : 'scan-positive';
    const title = `<strong>${escHtml(label)}</strong>`;
    return `<article class="scan-entry">
      <button class="scan-grid scan-row ${dlmm ? 'scan-dlmm-grid' : ''}" data-pool="${address}" data-pair="${escAttr(label)}">
      ${dlmm ? `<span class="scan-pair"><span class="scan-avatar">${escHtml(label.slice(0, 2).toUpperCase())}
          ${typeof avatar === 'string' && /^https:\/\//i.test(avatar) ? `<img src="${escAttr(avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>
          <span>${title}<small title="${lpNumber(metrics.tokenAgeSec) === null ? 'Umur pool' : 'Umur token'}">${age(ageValue)} · ${format(metrics.holderCount, compact)} holder</small></span></span>
        <span>${format(metrics['volumeUsd_' + period], usd)}<small>${format(metrics['swapCount_' + period], compact)} TX</small></span>
        ${display === 'market' ? `<span>${format(metrics.marketCapUsd, usd)}<small class="${grade(change)}">${signed(change)}</small></span>` :
          display === 'ratio' ? `<span>${format(metrics.feeTvl24hPct)}${lpNumber(metrics.feeTvl24hPct) === null ? '' : '%'}<small>${format(metrics.tvlUsd, usd)}</small></span>` :
            `<span title="${escAttr(feeSource(fee))}">${feeText(fee)}<small>${escHtml(periodLabel(config().feePeriod))}</small></span>`}` :
        `<span>${title}<small>${format(metrics.marketCapUsd, usd)} · ${pool.product === 'dlmm-pro' ? 'Pro' : 'DLMM'}</small></span>
        <span>${chartPrice(trend.support ?? trend.resistance)}<small>${escHtml(unit(pool))} · ${escHtml(config().timeframe ?? '1h')}</small></span>
        <span><strong class="${trend.validSupport === true ? 'scan-positive' : ''}">${signed(trend.levelDistancePct ?? trend.distancePct)}</strong>
          <small>${stale || trend.fresh !== true ? 'Tertunda' : format(metrics.tvlUsd, usd)}</small></span>`}
      </button>${whaleBadges(row.whales, address, stale)}</article>`;
  }
  function request(view: 'results' | 'whales' | 'watchlist', offset: number) {
    const route = discovery + '/' + mode;
    const body = { config: { ...config(), ...((state().watchlist && view !== 'results') ? { lane: 'all' } : {}) }, view, offset };
    const key = JSON.stringify([route, body]);
    return api.query(route, body).then(value => {
      const result = lpRecord(value);
      if (result.value) {
        last.delete(key);
        last.set(key, lpRecord(result.value));
        if (last.size > 16) last.delete(last.keys().next().value!);
      }
      return result;
    }).catch(() => last.has(key) ? { state: 'stale', value: last.get(key) } : { state: 'unavailable' });
  }
  function loadWhales(parent: number) {
    const wrap = part('whale-pools');
    wrap.innerHTML = `<div class="between"><h3>Pool Whale Aktif</h3><button class="btn-ghost" data-whale-all>${expanded ? 'Ringkas' : 'Lihat semua ›'}</button></div><small class="muted">Memuat Whale Radar…</small>`;
    const page = whaleOffset, showAll = expanded;
    void request('whales', page).then(reply => {
      if (parent !== serial || !host.isConnected || page !== whaleOffset || showAll !== expanded) return;
      const value = lpRecord(reply.value);
      const stale = reply.state === 'stale';
      const radar = lpRecord(health.whaleRadar);
      const status = stale ? 'Data terakhir · Status aktif perlu diperbarui' :
        !reply.value ? 'Whale Radar tidak tersedia' : whaleStatus(radar.status);
      const rows = lpRows(value.data).slice(0, showAll ? 25 : 3);
      wrap.querySelector('small')!.textContent = status;
      wrap.insertAdjacentHTML('beforeend', rows.map(row => {
        const pool = lpRecord(row.pool), address = pool.address;
        if (typeof address !== 'string' || !scannerAddress.test(address)) return '';
        const excluded = Array.isArray(row.excludedBy) ? row.excludedBy.map(key => reasonLabel(String(key))) : [];
        if (state().watchlist && Array.isArray(value.watchedPools) && !value.watchedPools.includes(address)) excluded.push('Watchlist');
        const outside = row.matches === false || excluded.length > 0;
        const label = pool.name || pool.baseMint ? pair(pool) : mintLabel(address);
        return `<div class="scan-whale-pool"><button data-pool="${address}" data-pair="${escAttr(label)}">${escHtml(label)}</button>
          ${outside ? `<small class="muted">Di luar filter · ${escHtml(excluded.join(', ') || 'Cakupan katalog')}</small>` : ''}
          ${whaleBadges(row.whales, address, stale)}</div>`;
      }).join('') || (status === 'Tersedia' ? '<p class="muted">Belum ada posisi aktif.</p>' : ''));
      if (showAll) wrap.insertAdjacentHTML('beforeend', pages(page > 0, lpNumber(value.nextOffset) !== null, 'whale-page'));
    });
  }
  async function load() {
    const id = ++serial;
    const dlmm = mode === 'dlmm';
    controls();
    renderHero({}, 'loading');
    results.setAttribute('aria-busy', 'true');
    results.innerHTML = '<p class="muted" role="status">Memuat ScreeningLP…</p>';
    const [reply, healthReply] = await Promise.all([
      request(state().watchlist ? 'watchlist' : 'results', offset),
      read(discovery + '/health').catch(() => null),
    ]);
    if (id !== serial || !host.isConnected) return;
    health = lpRecord(healthReply?.value);
    results.removeAttribute('aria-busy');
    const value = lpRecord(reply.value);
    const rows = lpRows(value.data);
    currentRows = rows;
    nextOffset = lpNumber(value.nextOffset);
    const stale = reply.state === 'stale';
    if (!stale) for (const row of rows) {
      const fees = lpRecord(lpRecord(row.fees).pool);
      const pool = lpRecord(row.pool);
      const checkedAt = lpNumber(pool.observedAt);
      const asOf = lpNumber(value.asOf);
      if (checkedAt !== null && asOf !== null && checkedAt <= asOf && asOf - checkedAt <= 900) {
        const sol = lpRecord(fees.sol);
        const quoteAt = lpNumber(lpRecord(sol.conversion).timestamp);
        for (const [period, amount] of Object.entries(lpRecord(pool.feesByPeriodUsd))) {
          if (lpNumber(amount) === null || Number(amount) < 0) continue;
          feeEvidence.set('poolFeesUsd:' + period, checkedAt + 900);
          if (sol.status === 'ok' && quoteAt !== null) feeEvidence.set('poolFeesSol:' + period, Math.min(quoteAt + 300, checkedAt + 900));
        }
      }
      for (const [unitKey, metric] of [['usd', 'poolFeesUsd'], ['sol', 'poolFeesSol']]) {
        const fee = lpRecord(fees[unitKey]);
        if (fee.status === 'ok' && lpNumber(fee.value) !== null && asOf !== null) {
          const observedAt = lpNumber(fee.observedAt) ?? asOf;
          const conversionAt = lpNumber(lpRecord(fee.conversion).timestamp) ?? asOf;
          feeEvidence.set(metric + ':' + fee.period, unitKey === 'sol' ? Math.min(observedAt + 900, conversionAt + 300) : observedAt + 900);
        }
      }
    }
    renderHero(value, reply.state);
    const period = state().window, display = state().display;
    results.innerHTML = `<div class="between scan-result-meta"><small class="muted">${reply.value ?
      format(value.total) + ' hasil' + (rows.length ? ' · ' + format(offset + 1) + '–' + format(offset + rows.length) : '') : 'Hasil N/A'}</small>
      ${dlmm ? `<select data-display aria-label="Metrik tampilan">${choices({ market: 'MC / Harga %', ratio: 'Fee / TVL', 'pool-usd': 'Fee pool · USD', 'pool-sol': 'Fee pool · SOL' }, display)}</select>` : ''}</div>
      <div class="card scan-list"><div class="scan-grid scan-list-head ${dlmm ? 'scan-dlmm-grid' : ''}">
      ${dlmm ? `<span>Pool / Usia</span><span>Vol / TXs</span><span>${display === 'market' ? 'MC / ' + windows[period] + '%' :
        display === 'ratio' ? 'Fee / TVL 24j' : 'Fee LP Pool'}</span>` : '<span>Pool / MC</span><span>Support</span><span>Jarak ST</span>'}</div>
      ${rows.map(row => rowHtml(row, stale)).join('') || `<p class="empty muted">${reply.value ? 'Tidak ada pool untuk filter ini.' : 'ScreeningLP belum dapat dihubungi.'}</p>`}</div>
      ${pages(offset > 0, nextOffset !== null, 'page')}`;
    loadWhales(id);
  }
  function update() {
    offset = 0; whaleOffset = 0;
    save();
    void load();
  }
  host.onchange = event => {
    const target = event.target as HTMLSelectElement;
    if (target.matches('[data-frame]')) config().timeframe = target.value;
    else if (target.matches('[data-sort]')) config().sort = target.value;
    else if (target.matches('[data-display]')) state().display = target.value as ScreenState['display'];
    else if (target.matches('[data-window]')) {
      state().window = target.value as ScreenState['window'];
      config().sort = config().sort.replace(/^(volumeUsd|swapCount)_.*$/, '$1_' + target.value);
    } else return;
    update();
  };
  host.addEventListener('error', event => {
    if (event.target instanceof HTMLImageElement && event.target.closest('.scan-avatar')) event.target.remove();
  }, true);
  host.onclick = event => {
    const target = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!target) return;
    const data = target.dataset;
    if (data.pool || data.whale || data.scanSettings !== undefined) target.focus({ preventScroll: true });
    if (data.pool) return openPool(data.pool, data.pair ?? 'Pool', (config().timeframe ?? '1h') as ScannerFrame, mode,
      currentRows.find(row => lpRecord(row.pool).address === data.pool)?.fees);
    if (data.whale) return openWhales(mode, data.whale);
    if (data.scanSettings !== undefined) {
      const currentMode = mode;
      const feeKeys = new Set([...feeEvidence].filter(([, expires]) => expires > Date.now() / 1000).map(([key]) => key));
      editScreen(mode, config(), state().preset, capabilities, feeKeys, (next, preset) => {
        if (mode !== currentMode) return;
        state().config = next;
        state().preset = preset;
        if (preset !== 'custom') {
          state().watchlist = false;
          state().window = '1h';
        }
        update();
      });
      return;
    }
    if (data.mode) {
      if (mode === data.mode) return;
      mode = data.mode as ScreenMode;
      expanded = false;
      update();
    } else if (data.lane) {
      state().watchlist = data.lane === 'watchlist';
      config().lane = state().watchlist ? 'all' : data.lane;
      state().preset = 'custom';
      if (data.lane === 'early') { config().sort = 'poolAgeSec'; config().direction = 'asc'; }
      if (data.lane === 'high-volume') { config().sort = 'volumeUsd_' + state().window; config().direction = 'desc'; }
      update();
    } else if (data.direction !== undefined) {
      config().direction = config().direction === 'asc' ? 'desc' : 'asc';
      update();
    } else if (data.page) {
      offset = data.page === 'next' ? nextOffset ?? offset : Math.max(0, offset - 25);
      void load();
    } else if (data.whaleAll !== undefined || data.whalePage) {
      if (data.whaleAll !== undefined) { expanded = !expanded; whaleOffset = 0; }
      else whaleOffset = Math.max(0, whaleOffset + (data.whalePage === 'next' ? 25 : -25));
      loadWhales(serial);
    } else if (data.scanRefresh !== undefined) void load();
  };
  if (wallet) void api.put(apiPath + '/wallet', { wallet }).catch(() => undefined);
  void read(discovery + '/capabilities').then(reply => {
    if (host.isConnected) { capabilities = lpRecord(reply.value); controls(); }
  }).catch(() => undefined);
  void load();
  if (initialPool && scannerAddress.test(initialPool)) openPool(initialPool, 'Detail pool', deepFrame ?? '1h', mode);
}

export function openPool(address: string, title: string, initial: ScannerFrame, mode: ScreenMode = 'limit-order', rowFees?: unknown) {
  let frame = initial, interval = '1h', tab = 'Aktivitas', scope = 'pool';
  let summary: LpRecord = {}, meta: LpRecord = {}, status: unknown;
  let watch = false, serial = 0, tabSerial = 0;
  let history: LpRecord[] = [], nextBefore: number | null = null, loadingOlder = false;
  const options = { volume: true, trend: true, log: false };
  let priceView = '';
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
  const source = discovery + '/' + mode + '/' + address + '/';
  const chart = mountTradingChart(surface, element('crosshair'), () => void older());
  const dialog = modal.el.closest('dialog')!;
  dialog.addEventListener('close', () => chart.destroy(), { once: true });
  const candles = () => lpRecord(summary.candles);
  const indicator = () => lpRecord(summary.indicator);
  const signal = () => lpRecord(summary.scanner);
  const quote = () => unit(meta);
  const quoteSelected = () => !priceView || priceView === quote();
  function drawChart(preserve = true) {
    const data = chartRows(history, candles().current, indicator().data, frame);
    chart.set(data, frame, quote(), lpNumber(signal().price) ?? lpNumber(data.at(-1)?.close), options, preserve);
    surface.classList.toggle('scan-chart-unavailable', !quoteSelected());
    surface.tabIndex = quoteSelected() ? 0 : -1;
    surface.setAttribute('aria-hidden', String(!quoteSelected()));
    const freshness = [sourceLabel(candles().status), sourceLabel(candles().upstreamStatus)].filter(Boolean);
    element('series-note').textContent = !quoteSelected() ? 'OHLCV historis dalam ' + priceView + ' tidak tersedia.' :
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
      if (!value.pool || reply.state === 'stale' || ['retry', 'stale', 'unavailable'].includes(String(page.status))) {
        throw new Error('History unavailable');
      }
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
    const change = lpNumber(summary.poolChange24hPct ?? meta.tokenChange24hPct);
    const bar = lpRecord(candles().current ?? history.at(-1));
    const fee = lpRecord(rowFees ?? summary.fees), poolFee = lpRecord(fee.pool);
    element('pool-header').innerHTML = `<div class="between wrap"><strong class="scan-hero-price">${chartPrice(st.price ?? bar.close)} <small>${escHtml(quote())}</small></strong>
      <span class="${change === null ? 'muted' : change < 0 ? 'scan-negative' : 'scan-positive'}">${signed(change)} · 24j</span></div>
      <div class="between wrap muted"><span>${lpNumber(summary.priceUsd) === null ? 'USD N/A' : '≈ $' + chartPrice(summary.priceUsd) + ' · ' + escHtml(summary.usdSource ?? 'Jupiter')}</span>
      <small>${stateLabel(status)}${st.fresh === false ? ' · Tertunda' : ''} · ${when(st.priceObservedAt ?? bar.time)}</small></div>`;
    element('chart-tools').innerHTML = `${scannerFrames.map(key => button('chart-frame', key, frame === key)).join('')}
      <button data-chart-trend aria-pressed="${options.trend}" title="Supertrend">ST</button>
      <button data-chart-options aria-expanded="${!element('chart-settings').hidden}" aria-label="Pengaturan chart">⚙</button>
      <button data-chart-full aria-pressed="${dialog.classList.contains('scan-fullscreen')}" aria-label="Layar penuh">⛶</button>`;
    const units = [...new Set([quote(), 'SOL', 'USDC', 'USD'])].filter(value => value !== 'N/A');
    element('chart-settings').innerHTML = `<label><input type="checkbox" data-chart-volume ${options.volume ? 'checked' : ''}> Volume</label>
      <label><input type="checkbox" data-chart-log ${options.log ? 'checked' : ''}> Log</label>
      <select data-chart-price aria-label="Satuan harga">${choices(Object.fromEntries(units.map(value =>
        [value, value + (value === quote() ? '' : ' · N/A')])), priceView || quote())}</select>`;
    const dir = st.direction === 'bullish' ? 'Bullish' : st.direction === 'bearish' ? 'Bearish' : 'N/A';
    element('signal').innerHTML = `<span>Supertrend (${format(indicator().atrLength)}, ${format(indicator().multiplier)})</span>
      <strong class="${st.direction === 'bearish' ? 'scan-negative' : st.direction === 'bullish' ? 'scan-positive' : 'muted'}">${dir === 'N/A' ? dir :
        dir + ' · ' + signed(st.levelDistancePct ?? st.distancePct) + (st.direction === 'bearish' ? ' ke resistance' : ' ke support')}</strong>`;
    element('pool-metrics').innerHTML = [
      ['Market cap', format(meta.marketCapUsd, usd)], ['Likuiditas pool', format(meta.activeLiquidityUsd, usd)], ['Holder', format(meta.holderCount)],
    ].map(([label, value]) => `<section class="card"><span class="muted">${label}</span><strong>${value}</strong></section>`).join('');
    element('pool-metrics').innerHTML += `<section class="card scan-fee-detail">${info([
      ['Total Fees (SOL)', feeText(fee.token) + ' · ' + feeSource(fee.token)],
      ['Fee LP Pool', feeText(poolFee.usd) + ' · ' + feeSource(poolFee.usd)],
      ['Fee LP Pool · SOL', feeText(poolFee.sol) + ' · ' + feeSource(poolFee.sol)],
    ])}</section>`;
    element('detail-tabs').innerHTML = ['Aktivitas', 'Holder', ...(mode === 'limit-order' ? ['Supertrend'] : [])].map(key => button('detail-tab', key, tab === key)).join('');
    element('pool-actions').innerHTML = `<button data-watch aria-pressed="${watch}">${watch ? '✓ Dipantau' : '☆ Pantau'}</button><button data-create-alert>Buat alert</button>
      ${['dlmm', 'dlmm-pro'].includes(String(meta.product)) ? `<a href="https://app.meteora.ag/${meta.product}/${address}" target="_blank" rel="noopener noreferrer">Buka di Meteora ↗</a>` : ''}`;
  }
  function renderTab() {
    let content = '';
    if (tab === 'Aktivitas') {
      const data = extra.get('activity') ?? { pool: summary.activity };
      const row = lpRecord(lpRecord(data[scope])[interval]);
      const buy = lpNumber(row.buyVolumeUsd), sell = lpNumber(row.sellVolumeUsd);
      const bar = buy !== null && sell !== null && buy >= 0 && sell >= 0 && buy + sell > 0 ? buy / (buy + sell) * 100 : null;
      content = `<div class="card scan-stack"><div class="between wrap"><div><small class="muted">Volume · ${interval}</small><h2>${format(row.volumeUsd, usd)}</h2></div>
        <div class="lp-center-controls">${['5m', '1h', '6h', '24h'].map(key => button('activity-window', key, interval === key)).join('')}</div></div>
        <div class="lp-center-controls">${[['pool', 'Pool · Meteora'], ['token', 'Token · Jupiter']].map(([key, label]) =>
          `<button data-activity-scope="${key}" aria-pressed="${scope === key}">${label}</button>`).join('')}</div>
        <div class="between"><span class="scan-positive">Beli · ${format(buy, usd)}</span><span class="scan-negative">${format(sell, usd)} · Jual</span></div>
        ${bar === null ? '' : `<div class="scan-split" role="img" aria-label="${number.format(bar)}% volume beli" style="--buy:${bar}%"></div>`}
        <div class="between muted"><small>${format(row.buyCount)} beli</small><small>${format(row.sellCount)} jual</small></div>
        ${info([['Trader unik', format(row.uniqueTraders)], ['Swap', format(row.swapCount)], ['Volume organik', format(row.organicVolumeUsd, usd)],
          ['Skor organik', scope === 'token' ? format(data.tokenOrganicScore) : 'N/A']])}
        <small class="muted">${escHtml([sourceLabel(scope === 'pool' ? row.status : data.tokenStatus), sourceLabel(scope === 'pool' ? row.upstreamStatus : data.tokenUpstreamStatus)].filter(Boolean).join(' · '))}</small>
        <small class="muted">${scope === 'pool' ? 'Meteora · Pool · ' + when(row.windowEndAt ?? row.observedAt) : 'Jupiter · Token · ' +
          when(typeof data.tokenUpdatedAt === 'string' ? Date.parse(data.tokenUpdatedAt) / 1000 : null)}</small></div>`;
    } else if (tab === 'Holder') {
      const data = extra.get('holders') ?? meta, sec = lpRecord(data.security);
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
      const page = lpRecord(value.candles);
      const retry = ['retry', 'stale', 'unavailable'].includes(String(page.status));
      if (value.pool && !(retry && history.length)) {
        summary = value;
        meta = lpRecord(value.pool);
        const batch = lpRows(page.data);
        const first = lpNumber(batch[0]?.time);
        const retained = reset || first === null ? [] : history.filter(row => (lpNumber(row.time) ?? Infinity) < first);
        history = [...retained, ...batch];
        if (!retained.length) nextBefore = lpNumber(page.nextBefore);
      }
      status = (retry || !value.pool) && meta.address ? 'stale' : reply.state;
      draw();
      drawChart(!reset);
      renderTab();
      element('pool-status').textContent = !value.pool ? 'Detail pool tidak tersedia.' :
        retry ? 'Pembaruan candle tertunda. Gunakan Segarkan detail untuk mencoba lagi.' : '';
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
      const reply = await read(apiPath + '/' + address + '/' + key);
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
