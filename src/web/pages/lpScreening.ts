import { lpNumber, lpRecord, lpRows, type LpRecord } from '../../shared/lpCenter.js';
import { mintLabel, scannerAddress, scannerFrames, scannerFrameSeconds, type ScannerFrame } from '../../shared/screening.js';
import { icons } from '../components/icons.js';
import { openModal } from '../components/modal.js';
import { api } from '../lib/api.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { chartRows, chartPrice, mountTradingChart } from '../lib/screenChart.js';
import { openAlertSettings } from './lpAlerts.js';
import { defaultScreen, editScreen, periodLabel, reasonLabel, sortChoices, windows, type AgeUnits, type ScreenConfig } from './lpScreenFilters.js';

import { apiPath, button, choices, compact, format, info, number, pair, read, signed, sourceLabel, stateLabel, unit, usd, when } from './lpScreenView.js';
import { mountLimitOrder } from './lpLimitScreen.js';

type ScreenMode = 'dlmm' | 'limit-order';
type ScreenState = {
  config: ScreenConfig; preset: string; window: keyof typeof windows;
  display: 'market' | 'ratio' | 'pool-usd' | 'pool-sol'; watchlist: boolean;
  ageUnits?: AgeUnits;
};

const discovery = apiPath + '/discovery';
const savedScreen = 'fintrack-screening-v2:dlmm';
const defaultState = (): ScreenState => ({
  config: defaultScreen(), preset: 'semua', window: '1h', display: 'market', watchlist: false,
});
const poolMetric = (key: string) => key.replace(/^(volumeUsd|swapCount)_/, (_, field) =>
  field === 'volumeUsd' ? 'poolVolumeUsd_' : 'poolSwapCount_');
function restoreScreen(): ScreenState {
  try {
    const saved = JSON.parse(localStorage.getItem(savedScreen) ?? 'null');
    if (saved?.config && Object.hasOwn(windows, saved.window)) {
      const restored: ScreenState = { ...defaultState(), ...saved, config: { ...defaultScreen(), ...saved.config } };
      const { config } = restored;
      if (config.ranges) for (const [key, bounds] of Object.entries(config.ranges)) {
        const metric = poolMetric(key);
        if (metric === key) continue;
        config.ranges[metric] ??= bounds;
        delete config.ranges[key];
      }
      config.sort = poolMetric(config.sort);
      if (config.lane === 'high-volume' && restored.preset === 'custom') {
        config.lane = 'trending';
        if (config.sort === 'poolVolumeUsd_' + restored.window) config.sort = 'windowVolume';
      }
      return restored;
    }
  } catch { /* A previous local preference can be malformed. */ }
  return defaultState();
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
function feeSource(value: unknown, includeUnit = true) {
  const fee = lpRecord(value);
  const source = fee.source === 'meteora_product_pools' ? 'Meteora' : fee.scope === 'token_gmgn_total_fees' ? 'GMGN' : 'Sumber N/A';
  return [source, includeUnit ? fee.unit : '', typeof fee.period === 'string' ? periodLabel(fee.period) : 'Periode N/A',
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
function openWhales(address: string) {
  const modal = openModal('Whale di pool', '<div role="status">Memuat Whale Radar…</div>', { sheet: true });
  void read(discovery + '/dlmm/' + address + '/whales').then(reply => {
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
  const modeKey = 'fintrack-screening-mode';
  host.innerHTML = `<section class="scan-stack"><div class="scan-segment scan-mode" aria-label="Mode screening">
    <button data-mode="dlmm">DLMM</button><button data-mode="limit-order">Limit Order</button></div>
    <div data-dlmm-screen hidden></div><div data-lo-screen hidden></div></section>`;
  const dlmm = host.querySelector<HTMLElement>('[data-dlmm-screen]')!;
  const lo = host.querySelector<HTMLElement>('[data-lo-screen]')!;
  const tabs = host.querySelectorAll<HTMLButtonElement>('[data-mode]');
  function select(mode: ScreenMode) {
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode));
    dlmm.hidden = mode !== 'dlmm';
    lo.hidden = mode !== 'limit-order';
    if (!dlmm.hidden && !dlmm.childElementCount) mountDlmm(dlmm);
    if (!lo.hidden && !lo.childElementCount) mountLimitOrder(lo, openPool);
  }
  for (const tab of tabs) tab.onclick = () => {
    const mode = tab.dataset.mode as ScreenMode;
    localStorage.setItem(modeKey, mode);
    select(mode);
  };
  if (wallet) void api.put(apiPath + '/wallet', { wallet }).catch(() => undefined);
  select(initialPool || localStorage.getItem(modeKey) === 'limit-order' ? 'limit-order' : 'dlmm');
  if (initialPool && scannerAddress.test(initialPool)) openPool(initialPool, 'Detail pool', deepFrame ?? '1h');
}

function mountDlmm(host: HTMLElement) {
  const preferences = restoreScreen();
  const state = () => preferences;
  const config = () => state().config;
  let capabilities: LpRecord = {}, health: LpRecord = {};
  let offset = 0, nextOffset: number | null = null, serial = 0;
  let whaleOffset = 0, expanded = false;
  let currentRows: LpRecord[] = [];
  const last = new Map<string, LpRecord>();
  const activeCount = () => Object.keys(config().ranges ?? {}).length + Object.keys(config().flags ?? {}).length +
    Number(Boolean(config().quote && config().quote !== 'all')) + Number(Boolean(config().product && config().product !== 'all')) +
    Number(Boolean(config().launchpad)) + Number(Boolean(config().minWhales)) +
    Number(Boolean(config().whale && config().whale !== 'all'));
  const save = () => { try { localStorage.setItem(savedScreen, JSON.stringify(state())); } catch { /* Browser storage is optional. */ } };
  host.innerHTML = `<section class="scan-stack scan-discovery">
    <div data-hero></div><div data-controls></div>
    <div class="scan-results" data-results aria-live="polite"></div>
    <section class="card scan-whale-pools" data-whale-pools></section></section>`;
  const part = (name: string) => host.querySelector<HTMLElement>('[data-' + name + ']')!;
  const results = part('results');
  const pages = (previous: boolean, next: boolean, type: string) => previous || next ? `<div class="scan-pages">
    ${previous ? `<button data-${type}="prev">Sebelumnya</button>` : ''}
    ${next ? `<button data-${type}="next">Berikutnya</button>` : ''}</div>` : '';
  const discoveryViews = { trending: 'Trending', early: 'Baru', all: 'Semua', watchlist: 'Watchlist' };
  function controls() {
    const lane = state().watchlist ? 'watchlist' : config().lane ?? 'all';
    const sorts = sortChoices(capabilities, state().window, config().lane === 'trending');
    const sort = config().sort;
    if (!Object.hasOwn(sorts, sort)) sorts[sort] = reasonLabel(sort);
    part('controls').innerHTML = `<div class="scan-stack">
      <div class="scan-segment scan-lanes" aria-label="Kategori DLMM">${Object.entries(discoveryViews).map(([key, label]) =>
        `<button data-lane="${key}" aria-pressed="${lane === key}">${label}</button>`).join('')}</div>
      <div class="scan-toolbar">
        <select data-window aria-label="Periode volume">${choices(windows, state().window)}</select>
        <select data-sort aria-label="Urutkan">${choices(sorts, sort)}</select>
        <button class="scan-direction" data-direction aria-label="Urutan ${config().direction.toUpperCase()}">${config().direction === 'asc' ? '↑' : '↓'}</button>
        <button class="scan-filter-trigger" data-scan-settings>${icons.filter} Filter${activeCount() ? ' (' + activeCount() + ')' : ''}</button>
      </div>
    </div>`;
  }
  const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit' });
  function renderHero(value: LpRecord, replyState: unknown) {
    const timestamp = lpNumber(value.asOf);
    const unsupported = !state().watchlist && lpRecord(value.trending).supported === false;
    const status = unsupported ? 'N/A' : replyState === 'loading' ? 'Memuat' : health.healthy === false && (replyState === 'live' || replyState === 'cache') ?
      'Pemindai tertunda' : stateLabel(replyState);
    part('hero').innerHTML = `<div class="card scan-banner scan-banner-dlmm">
      <span class="scan-banner-icon">${icons.layers}</span>
      <div><strong>Screening DLMM</strong>
      <small>${format(unsupported ? null : value.total)} ${state().watchlist ? 'pool di Watchlist' : 'pool memenuhi filter'}</small></div>
      <button data-scan-refresh class="scan-banner-status" title="Segarkan screening">${status}${timestamp && timestamp > 0 && timestamp < 8.64e12 ? ' · ' + clock.format(timestamp * 1000) + ' WITA' : ''}</button></div>`;
  }
  function rowHtml(row: LpRecord, stale: boolean) {
    const pool = lpRecord(row.pool), metrics = lpRecord(row.metrics);
    const address = pool.address;
    if (typeof address !== 'string' || !scannerAddress.test(address)) return '';
    const label = pool.name || pool.baseMint ? pair(pool) : mintLabel(address);
    const period = state().window, display = state().display;
    const avatar = lpRecord(row.token).avatar;
    const ageValue = metrics.tokenAgeSec ?? metrics.poolAgeSec;
    const change = lpNumber(metrics['tokenPriceChangePct_' + period]);
    const fees = lpRecord(lpRecord(row.fees).pool);
    const fee = fees[display === 'pool-sol' ? 'sol' : 'usd'];
    const grade = (value: number | null) => value === null || Math.abs(value) < .005 ? 'muted' : value < 0 ? 'scan-negative' : 'scan-positive';
    const excluded = state().watchlist && (row.matches === false || row.outsideCatalog === true);
    const reasons = Array.isArray(row.excludedBy) ? row.excludedBy.map(key => reasonLabel(String(key))).join(', ') : '';
    const title = `<strong>${escHtml(label)}</strong>`;
    return `<article class="scan-entry">
      <button class="scan-grid scan-row scan-dlmm-grid" data-pool="${address}" data-pair="${escAttr(label)}">
      <span class="scan-pair"><span class="scan-avatar">${escHtml(label.slice(0, 2).toUpperCase())}
          ${typeof avatar === 'string' && /^https:\/\//i.test(avatar) ? `<img src="${escAttr(avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>
          <span>${title}<small title="${lpNumber(metrics.tokenAgeSec) === null ? 'Umur pool' : 'Umur token'}">${age(ageValue)} · ${format(metrics.holderCount, compact)} holder</small></span></span>
        <span>${format(metrics['poolVolumeUsd_' + period], usd)}<small>${format(metrics['poolSwapCount_' + period], compact)} TX</small></span>
        ${display === 'market' ? `<span>${format(metrics.marketCapUsd, usd)}<small class="${grade(change)}" title="Perubahan harga token · ${windows[period]}">${signed(change)}</small></span>` :
          display === 'ratio' ? `<span>${format(metrics.feeTvl24hPct)}${lpNumber(metrics.feeTvl24hPct) === null ? '' : '%'}<small>${format(metrics.tvlUsd, usd)}</small></span>` :
            `<span title="${escAttr(feeSource(fee))}">${feeText(fee)}<small>${escHtml(periodLabel(config().feePeriod))}</small></span>`}
      </button>${row.pendingWatch === true ? '<div class="scan-badges"><small class="scan-watch-badge">Tersimpan · Menunggu sinkron</small></div>' :
        excluded ? `<div class="scan-badges"><small class="scan-watch-badge" title="${escAttr(reasons)}">
        ${row.matches === false ? 'Di luar filter' : 'Di luar katalog'}</small></div>` : ''}
      ${whaleBadges(row.whales, address, stale)}</article>`;
  }
  function request(view: 'results' | 'whales' | 'watchlist', offset: number) {
    const route = discovery + '/dlmm';
    const screen = { ...config(), activityWindow: state().window };
    if (state().watchlist) {
      screen.lane = 'all';
      if (screen.sort === 'windowVolume') screen.sort = 'poolVolumeUsd_' + screen.activityWindow;
    }
    const body = { config: screen, view, offset };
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
    renderHero(value, reply.state);
    const period = state().window, display = state().display;
    const trending = !state().watchlist && config().lane === 'trending' ? lpRecord(value.trending) : {};
    const unsupported = trending.supported === false;
    const rankings = Object.values(lpRecord(trending.products)).map(lpRecord);
    const staleRanking = rankings.some(rank => rank.status === 'stale');
    results.innerHTML = `<div class="between scan-result-meta"><small class="muted">${reply.value ?
      format(value.total) + ' hasil' + (rows.length ? ' · ' + format(offset + 1) + '–' + format(offset + rows.length) : '') : 'Hasil N/A'}</small>
      <select data-display aria-label="Metrik tampilan">${choices({ market: 'MC / Harga %', ratio: 'Fee / TVL', 'pool-usd': 'Fee pool · USD', 'pool-sol': 'Fee pool · SOL' }, display)}</select></div>
      ${staleRanking ? '<small class="muted">Sebagian ranking Trending memakai data terakhir.</small>' : ''}
      <div class="card scan-list"><div class="scan-grid scan-list-head scan-dlmm-grid">
      <span>Pool / Usia</span><span>Vol / TXs pool</span><span>${display === 'market' ? 'MC / ' + windows[period] + '%' :
        display === 'ratio' ? 'Fee / TVL 24j' : 'Fee LP Pool'}</span></div>
      ${rows.map(row => rowHtml(row, stale)).join('') || `<p class="empty muted">${unsupported ?
        'Ranking Trending ' + windows[period] + ' belum tersedia.' : reply.value ?
          state().watchlist ? 'Belum ada pool di Watchlist.' : 'Tidak ada pool untuk filter ini.' : 'ScreeningLP belum dapat dihubungi.'}</p>`}</div>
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
    if (target.matches('[data-sort]')) config().sort = target.value;
    else if (target.matches('[data-display]')) state().display = target.value as ScreenState['display'];
    else if (target.matches('[data-window]')) {
      state().window = target.value as ScreenState['window'];
      config().sort = config().sort.replace(/^((?:pool|token)(?:VolumeUsd|SwapCount))_.*$/, '$1_' + target.value);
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
    if (data.pool) return openPool(data.pool, data.pair ?? 'Pool', '1h', 'dlmm',
      currentRows.find(row => lpRecord(row.pool).address === data.pool)?.fees);
    if (data.whale) return openWhales(data.whale);
    if (data.scanSettings !== undefined) {
      editScreen(config(), state().preset, capabilities, state().ageUnits ?? {}, (next, preset, ageUnits) => {
        state().config = next;
        state().preset = preset;
        state().ageUnits = ageUnits;
        if (preset !== 'custom') {
          state().watchlist = false;
          state().window = '1h';
        }
        update();
      });
      return;
    }
    if (data.lane) {
      state().watchlist = data.lane === 'watchlist';
      if (!state().watchlist) {
        config().lane = data.lane;
        state().preset = 'custom';
        if (data.lane === 'early') { config().sort = 'poolAgeSec'; config().direction = 'asc'; }
        else if (data.lane === 'trending') { config().sort = 'windowVolume'; config().direction = 'desc'; }
        else if (config().sort === 'windowVolume') config().sort = 'poolVolumeUsd_' + state().window;
      }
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
  void read(discovery + '/capabilities').then(reply => {
    if (host.isConnected) { capabilities = lpRecord(reply.value); controls(); }
  }).catch(() => undefined);
  void load();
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
  const source = (mode === 'dlmm' ? discovery + '/dlmm' : apiPath) + '/' + address + '/';
  const chart = mountTradingChart(surface, element('crosshair'), () => void older());
  const dialog = modal.el.closest('dialog')!;
  dialog.classList.add('scan-detail-dialog');
  dialog.addEventListener('close', () => chart.destroy(), { once: true });
  const candles = () => lpRecord(summary.candles);
  const indicator = () => lpRecord(summary.indicator);
  const signal = () => lpRecord(summary.scanner);
  const quote = () => unit(meta);
  function quotedPrice(data = chartRows(history, candles().current, indicator().data, frame)) {
    const st = signal();
    const price = lpNumber(st.price);
    const observedAt = lpNumber(st.priceObservedAt);
    if (price !== null && price > 0 && observedAt !== null && (st.priceFresh === true || st.fresh === true)) {
      return { value: price, at: observedAt, source: 'Harga pool' };
    }
    const bar = data.at(-1);
    if (bar) return { value: bar.close, at: bar.live ? lpNumber(lpRecord(candles().current).observedAt) ?? bar.time :
      bar.time + scannerFrameSeconds[frame], source: bar.live ? 'Candle sementara' : 'Close candle' };
    return { value: null, at: null, source: 'Harga N/A' };
  }
  const quoteSelected = () => !priceView || priceView === quote();
  function drawChart(preserve = true) {
    const data = chartRows(history, candles().current, indicator().data, frame);
    chart.set(data, frame, quote(), quotedPrice(data).value, options, preserve);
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
    const poolChange = lpNumber(summary.poolChange24hPct);
    const change = poolChange ?? lpNumber(meta.tokenChange24hPct);
    const price = quotedPrice();
    const stale = status === 'stale' || candles().status === 'stale' ||
      (st.priceFresh === false && price.source !== 'Harga pool') ||
      (price.at !== null && Date.now() / 1000 - price.at > scannerFrameSeconds[frame] * 2);
    const fee = lpRecord(rowFees ?? summary.fees), poolFee = lpRecord(fee.pool);
    element('pool-header').innerHTML = `<div class="between wrap"><strong class="scan-hero-price">${chartPrice(price.value)} <small>${escHtml(quote())}</small></strong>
      <span class="${change === null || Math.abs(change) < .005 ? 'muted' : change < 0 ? 'scan-negative' : 'scan-positive'}">
      ${signed(change)} · 24j${change === null ? '' : poolChange === null ? ' · Indeks token' : ' · Pool'}</span></div>
      <div class="between wrap muted"><span>${lpNumber(summary.priceUsd) === null ? 'USD N/A' : '≈ $' + chartPrice(summary.priceUsd) + ' · ' + escHtml(summary.usdSource ?? 'Jupiter')}</span>
      <small>${stale ? 'Tertunda · ' : price.source === 'Harga pool' ? 'Live · ' : ''}${price.source} · ${when(price.at)}</small></div>`;
    element('chart-tools').innerHTML = `${scannerFrames.map(key => button('chart-frame', key, frame === key)).join('')}
      <button data-chart-trend aria-pressed="${options.trend}" title="Supertrend">ST</button>
      <button data-chart-options aria-expanded="${!element('chart-settings').hidden}" aria-label="Pengaturan chart">⚙</button>
      <button data-chart-full aria-pressed="${dialog.classList.contains('scan-fullscreen')}" aria-label="Layar penuh">⛶</button>`;
    const units = [...new Set([quote(), 'SOL', 'USDC', 'USD'])].filter(value => value !== 'N/A');
    element('chart-settings').innerHTML = `<label><input type="checkbox" data-chart-volume ${options.volume ? 'checked' : ''}> Volume</label>
      <label><input type="checkbox" data-chart-log ${options.log ? 'checked' : ''}> Log</label>
      <select data-chart-price aria-label="Satuan harga">${choices(Object.fromEntries(units.map(value =>
        [value, value + (value === quote() ? '' : ' · N/A')])), priceView || quote())}</select>`;
    const closedBars = chartRows(history, null, indicator().data, frame);
    const onDemandTrend = indicator().source === 'on_demand_closed_candles';
    const level = onDemandTrend ? closedBars.at(-1)?.level : null;
    const direction = onDemandTrend ? level?.side : st.direction;
    const dir = direction === 'bullish' ? 'Bullish' : direction === 'bearish' ? 'Bearish' : 'N/A';
    const trendNote = closedBars.some(bar => bar.level !== null) ? 'Sinyal terkini N/A' :
      ['retry', 'unavailable', 'stale'].includes(String(candles().status)) ? 'Data indikator belum tersedia' :
      indicator().status === 'insufficient_data' || closedBars.length < (lpNumber(indicator().atrLength) ?? 10) + 1 ?
        'Riwayat belum cukup' : 'Indikator belum tersedia';
    const trendLabel = dir === 'N/A' ? 'N/A · ' + trendNote : level ? dir + ' · ' + chartPrice(level.value) + ' ' + quote() :
      dir + ' · ' + signed(st.levelDistancePct ?? st.distancePct) + (direction === 'bearish' ? ' ke resistance' : ' ke support');
    element('signal').innerHTML = `<span>Supertrend (${format(indicator().atrLength)}, ${format(indicator().multiplier)})</span>
      <strong class="${direction === 'bearish' ? 'scan-negative' : direction === 'bullish' ? 'scan-positive' : 'muted'}">${escHtml(trendLabel)}</strong>`;
    element('pool-metrics').innerHTML = [
      ['Market cap', format(meta.marketCapUsd, usd)], ['Likuiditas pool', format(meta.activeLiquidityUsd, usd)], ['Holder', format(meta.holderCount)],
    ].map(([label, value]) => `<section class="card"><span class="muted">${label}</span><strong>${value}</strong></section>`).join('');
    if (mode === 'dlmm') element('pool-metrics').insertAdjacentHTML('beforeend', `<section class="card scan-fee-detail">
      ${[['Total Fees token', fee.token], ['Fee LP Pool', poolFee.usd], ['Fee LP Pool · SOL ekuivalen', poolFee.sol]]
        .map(([label, value]) => {
          const fee = lpRecord(value);
          const amount = fee.status === 'ok' ? lpNumber(fee.value) : null;
          return `<div><small>${escHtml(label)}</small><strong>${format(amount)}${amount !== null && fee.unit ? ' ' + escHtml(fee.unit) : ''}</strong>
            <small>${escHtml(feeSource(fee, false))}</small></div>`;
        }).join('')}</section>`);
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
        <small class="muted">${escHtml([...new Set([sourceLabel(scope === 'pool' ? row.status : data.tokenStatus), sourceLabel(scope === 'pool' ? row.upstreamStatus : data.tokenUpstreamStatus)].filter(Boolean))].join(' · '))}</small>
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
