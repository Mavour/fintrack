import { lpNumber, lpRecord, lpRows, type LpRecord } from '../../shared/lpCenter.js';
import { mintLabel, scannerAddress, scannerFrames, type ScannerFrame } from '../../shared/screening.js';
import { icons } from '../components/icons.js';
import { openModal } from '../components/modal.js';
import { api, isApiReadPaused } from '../lib/api.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { chartMarkup, chartPrice } from '../lib/screenChart.js';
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
const stateLabel = (state: unknown) => state === 'live' ? 'Live' : state === 'cache' ? 'Cache' : state === 'stale' ? 'Data terakhir' : 'Tidak tersedia';

async function read(path: string) {
  const response = lpRecord(await api.get(path));
  return isApiReadPaused() && response.value ? { ...response, state: 'stale' } : response;
}

export function mountScreening(host: HTMLElement, initialPool?: string, initialFrame?: string) {
  const deepFrame = scannerFrames.find(key => key === initialFrame);
  let frame: ScannerFrame = deepFrame ?? '1h';
  let mode = 'limit-order', filter = 'near', sort = 'distance', offset = 0, security = 'any', product = 'all';
  let proximity = 5, serial = 0, total = 0;
  host.innerHTML = `<section class="scan-stack"><div class="between"><h2>Screening</h2><div class="lp-sheet-actions">
    <button class="btn-ghost lp-icon" data-scan-refresh aria-label="Segarkan screening">${icons.refresh}</button><button data-scan-settings>Filter</button></div></div>
    <div class="lp-center-controls" data-modes></div><div data-results aria-live="polite"></div></section>`;
  const results = host.querySelector<HTMLElement>('[data-results]')!;
  const modes = host.querySelector<HTMLElement>('[data-modes]')!;
  const filterLabels = { near: 'Dekat', support: 'Support', new: 'Baru', all: 'Semua' };
  const sorts = { pool: 'Pool', marketCap: 'Market cap', support: 'Support per kuotasi', distance: 'Jarak',
    liquidity: 'Likuiditas aktif', tvl: 'TVL pool', volume: 'Volume 24j' };
  async function load() {
    const id = ++serial;
    modes.innerHTML = `<button data-mode="dlmm" aria-pressed="${mode === 'dlmm'}">DLMM</button>
      <button data-mode="limit-order" aria-pressed="${mode === 'limit-order'}">Limit Order</button>`;
    results.setAttribute('aria-busy', 'true');
    if (!results.childElementCount) results.textContent = 'Memuat ScreeningLP…';
    try {
      const search = new URLSearchParams({ mode, filter, sort, timeframe: frame, nearPct: String(proximity), offset: String(offset), security, product });
      const reply = await read(apiPath + '?' + search);
      if (id !== serial || !host.isConnected) return;
      const value = lpRecord(reply.value);
      const rows = lpRows(value.data);
      total = lpNumber(value.total) ?? 0;
      results.innerHTML = `<div class="scan-stack">
        <div class="card scan-support"><span class="muted">Supertrend · ${frame}</span><strong>${format(value.nearTotal)} dekat support</strong>
          <small>${stateLabel(reply.state)}${value.asOf ? ' · ' + when(value.asOf) : ''}</small></div>
        <div class="lp-center-controls scan-filters">${Object.entries(filterLabels).map(([key, label]) =>
          `<button data-filter="${key}" aria-pressed="${filter === key}">${label}</button>`).join('')}
          <select aria-label="Timeframe screening" data-frame>${scannerFrames.map(key => `<option ${key === frame ? 'selected' : ''}>${key}</option>`).join('')}</select></div>
        <label class="scan-sort">Urutkan <select data-sort>${Object.entries(sorts).map(([key, label]) =>
          `<option value="${key}" ${sort === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <div class="card scan-list"><div class="scan-grid scan-list-head"><span>Pool / MC</span><span>Support</span><span>Jarak</span></div>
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
          ${offset + 25 < total ? '<button data-page="25">Berikutnya</button>' : ''}</div></div>`;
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
      const modal = openModal('Filter screening', `<form class="scan-stack"><label>Jarak maksimum ke support (%)<input name="near" type="number" min="0" max="25" step="0.1" value="${proximity}" required></label>
        <label>Produk<select name="product">${['all', 'dlmm', 'dlmm-pro'].map(key =>
          `<option value="${key}" ${key === product ? 'selected' : ''}>${key === 'all' ? 'Semua' : key.toUpperCase()}</option>`).join('')}</select></label>
        <label><input name="security" type="checkbox" ${security === 'any' ? '' : 'checked'}> Saring menurut authority, konsentrasi, dan lock yang dilaporkan</label>
        <button class="btn-primary">Terapkan</button></form>`);
      modal.el.querySelector('form')!.onsubmit = event => {
        event.preventDefault();
        const options = new FormData(event.currentTarget as HTMLFormElement);
        proximity = Number(options.get('near'));
        product = String(options.get('product'));
        security = options.has('security') ? 'authority-and-lock' : 'any';
        offset = 0;
        modal.close();
        void load();
      };
      return;
    }
    if (data.mode) { mode = data.mode; filter = mode === 'dlmm' ? 'all' : 'near'; sort = mode === 'dlmm' ? 'volume' : 'distance'; offset = 0; }
    else if (data.filter) { filter = data.filter; offset = 0; }
    else if (data.page) offset = Math.min(Math.max(0, total - 1), Math.max(0, offset + Number(data.page)));
    else if (data.scanRefresh === undefined) return;
    void load();
  };
  void load();
  if (initialPool && scannerAddress.test(initialPool)) openPool(initialPool, 'Detail pool', frame);
}

export function openPool(address: string, title: string, initial: ScannerFrame) {
  let frame = initial, interval = '1h', tab = 'Aktivitas', scope = 'pool', count = 40, offset = 0;
  let summary: LpRecord = {}, meta: LpRecord = {}, status: unknown, selected: number | null = null;
  let watch = false, serial = 0, tabSerial = 0;
  const extra = new Map<string, LpRecord>();
  const modal = openModal(title, `<section class="scan-stack"><div data-pool-header></div>
    <div class="card scan-chart-card"><div class="lp-center-controls scan-chart-tools" data-chart-tools></div>
      <div data-candle-surface tabindex="0" aria-label="Grafik harga. Gunakan panah untuk menggeser dan tombol plus atau minus untuk zoom."></div>
      <small data-crosshair class="muted"></small><div class="between scan-context" data-signal></div></div>
    <div class="lp-center-metrics" data-pool-metrics></div>
    <div class="lp-center-controls" data-detail-tabs></div><div data-tab-content></div><p class="muted" role="status" data-pool-status></p>
    <div class="lp-center-controls" data-pool-actions></div></section>`, { sheet: true, refresh: () => { extra.clear(); void load(); void loadTab(); } });
  const element = (name: string) => modal.el.querySelector<HTMLElement>(`[data-${name}]`)!;
  const surface = element('candle-surface');
  const source = apiPath + '/' + address + '/';
  let chart = chartMarkup([], [], frame, count, offset);
  const candles = () => lpRecord(summary.candles);
  const indicator = () => lpRecord(summary.indicator);
  const signal = () => lpRecord(summary.scanner);
  const quote = () => unit(meta);
  function drawChart() {
    chart = chartMarkup(candles().data, indicator().data, frame, count, offset);
    surface.innerHTML = chart.html;
    const bar = selected === null ? undefined : chart.visible[selected];
    element('crosshair').textContent = bar ? `${when(bar.time)} · O ${chartPrice(bar.open)} · H ${chartPrice(bar.high)} · L ${chartPrice(bar.low)} · C ${chartPrice(bar.close)} ${quote()} · ${format(bar.volume, usd)}` : 'Candle tertutup · Volume USD';
  }
  function draw() {
    const heading = modal.el.closest('dialog')?.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    if (heading && meta.address) heading.textContent = pair(meta);
    const st = signal();
    const change = lpNumber(summary.poolChange24hPct);
    element('pool-header').innerHTML = `<div class="between wrap"><strong class="scan-hero-price">${chartPrice(st.price)} <small>${escHtml(quote())}</small></strong>
      <span class="${change === null ? 'muted' : change < 0 ? 'scan-negative' : 'scan-positive'}">${signed(change)} · 24j</span></div>
      <div class="between wrap muted"><span>${lpNumber(summary.priceUsd) === null ? 'USD N/A' : '≈ $' + chartPrice(summary.priceUsd) + ' · Jupiter'}</span>
      <small>${stateLabel(status)}${st.fresh === false ? ' · Tertunda' : ''} · ${when(st.priceObservedAt)}</small></div>`;
    element('chart-tools').innerHTML = `${scannerFrames.map(key => button('chart-frame', key, frame === key)).join('')}
      <details class="scan-more"><summary>Lain</summary><button data-older ${candles().nextBefore ? '' : 'disabled'}>Riwayat sebelumnya</button></details>
      <button data-zoom="-1" aria-label="Perkecil">−</button><button data-zoom="1" aria-label="Perbesar">+</button>`;
    const dir = st.direction === 'bullish' ? 'Bullish' : st.direction === 'bearish' ? 'Bearish' : 'N/A';
    element('signal').innerHTML = `<span>Supertrend (${format(indicator().atrLength)}, ${format(indicator().multiplier)})</span>
      <strong class="${st.direction === 'bearish' ? 'scan-negative' : 'scan-positive'}">${dir} · ${signed(st.distancePct)} ke support</strong>`;
    element('pool-metrics').innerHTML = [
      ['Market cap', format(meta.marketCapUsd, usd)], ['Likuiditas pool', format(meta.activeLiquidityUsd, usd)], ['Holder', format(meta.holderCount)],
    ].map(([label, value]) => `<section class="card"><span class="muted">${label}</span><strong>${value}</strong></section>`).join('');
    element('detail-tabs').innerHTML = ['Aktivitas', 'Holder', 'Supertrend'].map(key => button('detail-tab', key, tab === key)).join('');
    element('pool-actions').innerHTML = `<button data-watch aria-pressed="${watch}">${watch ? '✓ Dipantau' : '☆ Pantau'}</button><button data-create-alert>Buat alert</button>
      ${['dlmm', 'dlmm-pro'].includes(String(meta.product)) ? `<a href="https://app.meteora.ag/${meta.product}/${address}" target="_blank" rel="noopener noreferrer">Buka di Meteora ↗</a>` : ''}`;
    drawChart();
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
  async function load(before?: number) {
    const ticket = ++serial;
    const params = new URLSearchParams({ timeframe: frame });
    if (before) params.set('before', String(before));
    element('pool-status').textContent = 'Memuat detail…';
    try {
      const reply = await read(source + 'summary?' + params);
      if (ticket !== serial || !modal.el.isConnected) return;
      const value = lpRecord(reply.value);
      if (value.pool) {
        summary = value;
        meta = lpRecord(value.pool);
        offset = 0;
        selected = null;
      }
      status = !value.pool && meta.address ? 'stale' : reply.state;
      draw();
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
  const zoom = (delta: number) => { count = Math.max(8, Math.min(150, Math.round(count * (delta > 0 ? 0.75 : 1.33)))); pan(0); };
  function pan(amount: number) {
    offset = Math.max(0, Math.min(Math.max(0, chart.total - Math.min(8, count)), offset + amount));
    selected = null;
    drawChart();
  }
  let startX = 0, pinch = 0, moved = 0;
  const pointers = new Map<number, number>();
  surface.onpointerdown = event => {
    if (pointers.size >= 2) return;
    pointers.set(event.pointerId, event.clientX);
    surface.setPointerCapture(event.pointerId);
    if (pointers.size === 1) { startX = event.clientX; moved = 0; pinch = 0; }
    else pinch = Math.abs([...pointers.values()].reduce((a, b) => a - b));
  };
  surface.onpointermove = event => { if (pointers.has(event.pointerId)) pointers.set(event.pointerId, event.clientX); };
  surface.onpointercancel = event => { pointers.delete(event.pointerId); moved = 1; };
  surface.onpointerup = event => {
    if (!pointers.has(event.pointerId)) return;
    if (pointers.size === 2) {
      const size = Math.abs([...pointers.values()].reduce((a, b) => a - b));
      if (Math.abs(size - pinch) > 12) zoom(size > pinch ? 1 : -1);
      moved = 1;
    } else if (!moved && Math.abs(event.clientX - startX) > 8) pan(Math.round((event.clientX - startX) / 8));
    else if (!moved) {
      const rect = surface.getBoundingClientRect();
      const fraction = (event.clientX - rect.left) / rect.width;
      selected = Math.max(0, Math.min(chart.visible.length - 1, Math.floor((fraction * 360 - 8) / 282 * chart.visible.length)));
      drawChart();
    }
    pointers.delete(event.pointerId);
  };
  surface.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight', '+', '-'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === '+' || event.key === '-') zoom(event.key === '+' ? 1 : -1);
    else pan(event.key === 'ArrowLeft' ? 3 : -3);
  };
  modal.el.onclick = event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    const data = button.dataset;
    if (data.chartFrame) { frame = data.chartFrame as ScannerFrame; summary = {}; draw(); void load(); }
    else if (data.zoom) zoom(Number(data.zoom));
    else if (data.older !== undefined) { const before = lpNumber(candles().nextBefore); if (before !== null) void load(before); }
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
  void load();
  void loadTab();
}
