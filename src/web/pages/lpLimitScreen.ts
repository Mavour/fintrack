import { lpNumber, lpRecord, lpRows } from '../../shared/lpCenter.js';
import { scannerAddress, scannerFrames, screeningRanges, screeningSorts, type ScannerFrame } from '../../shared/screening.js';
import { icons } from '../components/icons.js';
import { openModal } from '../components/modal.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { readNumber } from '../lib/numericInput.js';
import { chartPrice } from '../lib/screenChart.js';
import { apiPath, choices, format, pair, read, signed, stateLabel, unit, usd, when } from './lpScreenView.js';

const key = 'fintrack-limit-order-filters';
const views = { near: 'Dekat', support: 'Support', new: 'Baru', all: 'Semua' };
const frames = Object.fromEntries(scannerFrames.map(frame => [frame, frame]));
const presets = { all: 'Semua', 'high-volume': 'Top Volume', early: 'Early Coins', 'low-cap': 'Low Cap',
  watchlist: 'Watchlist', positions: 'Posisi aktif', orders: 'Order aktif' };

function restore() {
  const saved = localStorage.getItem(key) ?? localStorage.getItem('fintrack-screening-filters');
  if (saved !== null) return new URLSearchParams(saved);
  const params = new URLSearchParams();
  try {
    const config = JSON.parse(localStorage.getItem('fintrack-screening-v2:limit-order') ?? 'null')?.config;
    if (!config) return params;
    for (const field of ['timeframe', 'nearPct', 'quote', 'product']) {
      if (config[field] !== undefined) params.set(field, String(config[field]));
    }
    const sortMap: Record<string, string> = { distancePct: 'distance', marketCapUsd: 'marketCap', tvlUsd: 'tvl',
      poolAgeSec: 'age', holderCount: 'holders', fdvUsd: 'fdv', baseFeePct: 'baseFee', dynamicFeePct: 'dynamicFee', feeTvl24hPct: 'feeTvl' };
    if (/^(volumeUsd|swapCount)_/.test(config.sort)) {
      params.set('sort', config.sort.startsWith('volume') ? 'volume' : 'transactions');
      params.set('activityWindow', config.sort.split('_')[1]);
    } else if (sortMap[config.sort]) params.set('sort', sortMap[config.sort]);
    if (config.direction === 'asc' || config.direction === 'desc') {
      // The earlier list sorts signed distances, while the discovery adapter used magnitudes.
      params.set('sortDirection', config.sort === 'distancePct' ? (config.direction === 'asc' ? 'desc' : 'asc') : config.direction);
    }
    const rangeMap: Record<string, string> = { marketCapUsd: 'MarketCapUsd', fdvUsd: 'FdvUsd', tvlUsd: 'TvlUsd',
      poolAgeSec: 'PoolAgeSec', tokenAgeSec: 'TokenAgeSec', holderCount: 'Holders', organicScore: 'OrganicScore',
      feeTvl24hPct: 'FeeTvlPct', binStepBps: 'BinStepBps', tickSpacing: 'TickSpacing', baseFeePct: 'BaseFeePct', dynamicFeePct: 'DynamicFeePct',
      volumeUsd_5m: 'Volume5mUsd', volumeUsd_1h: 'Volume1hUsd', volumeUsd_6h: 'Volume6hUsd', volumeUsd_24h: 'Volume24hUsd' };
    for (const [from, to] of Object.entries(rangeMap)) for (const bound of ['min', 'max']) {
      const value = config.ranges?.[from]?.[bound];
      if (Number.isFinite(value) && value >= 0) params.set(bound + to, String(value));
    }
  } catch { /* A previous preference can be malformed. */ }
  return params;
}

export function mountLimitOrder(host: HTMLElement, open: (address: string, title: string, frame: ScannerFrame) => void) {
  let preferences = restore();
  let serial = 0, offset = 0, next: number | null = null;
  let filter = Object.hasOwn(views, preferences.get('filter') ?? '') ? preferences.get('filter')! : 'near';
  let sort = Object.hasOwn(screeningSorts, preferences.get('sort') ?? '') ? preferences.get('sort')! : 'distance';
  let frame = scannerFrames.find(x => x === preferences.get('timeframe')) ?? '1h';
  const persist = () => {
    preferences.set('filter', filter);
    preferences.set('timeframe', frame);
    preferences.set('sort', sort);
    localStorage.setItem(key, String(preferences));
  };
  const chosen = (name: string, fallback: string) => preferences.get(name) || fallback;
  const activeCount = () => [...preferences].filter(([key, value]) =>
    key.startsWith('min') || key.startsWith('max') || key === 'quote' ||
    (['category', 'product'].includes(key) && value !== 'all') || (key === 'security' && value !== 'any')).length;
  host.innerHTML = `<section class="scan-stack scan-limit">
    <div data-lo-hero></div><div data-lo-controls></div><div class="scan-results" data-lo-results aria-live="polite"></div>
    <small class="muted" data-lo-coverage></small></section>`;
  const node = (name: string) => host.querySelector<HTMLElement>('[data-lo-' + name + ']')!;
  const results = node('results');
  function controls() {
    node('controls').innerHTML = `<div class="scan-segment scan-lanes" aria-label="Kategori Limit Order">${Object.entries(views).map(([id, label]) =>
      `<button data-lo-view="${id}" aria-pressed="${id === filter}">${label}</button>`).join('')}</div>
      <div class="scan-lo-sort"><select aria-label="Timeframe screening" data-frame>${choices(frames, frame)}</select>
      <label>Urutkan <select data-sort>${choices(screeningSorts, sort)}</select></label>
      <button class="scan-filter-trigger" data-lo-filter>${icons.filter} Filter${activeCount() ? ' (' + activeCount() + ')' : ''}</button></div>`;
  }
  function hero(value: Record<string, unknown>, status: string) {
    node('hero').innerHTML = `<div class="card scan-lo-hero"><div><small>Supertrend · ${frame}</small>
      <strong>${format(value.nearTotal)} dekat support</strong><small>${status}${value.asOf ? ' · ' + when(value.asOf) : ''}</small></div>
      <button class="btn-ghost lp-icon" data-lo-refresh aria-label="Segarkan screening">${icons.refresh}</button></div>`;
  }
  async function load() {
    const id = ++serial;
    controls();
    hero({}, 'Memuat');
    results.setAttribute('aria-busy', 'true');
    try {
      const qs = new URLSearchParams(preferences);
      for (const [key, value] of Object.entries({ mode: 'limit-order', filter, sort, timeframe: frame, offset: String(offset) })) qs.set(key, value);
      const reply = await read(apiPath + '?' + qs);
      if (id !== serial || !host.isConnected) return;
      const value = lpRecord(reply.value);
      const rows = lpRows(value.data);
      next = lpNumber(value.nextOffset) ?? ((lpNumber(value.total) ?? 0) > offset + rows.length && rows.length ? offset + rows.length : null);
      hero(value, stateLabel(reply.state));
      results.innerHTML = `<small class="muted">${reply.value ? format(value.total) + ' hasil · ' +
        (rows.length ? format(offset + 1) + '–' + format(offset + rows.length) : '0') : 'Hasil N/A'}</small>
        <div class="card scan-list"><div class="scan-grid scan-list-head"><span>Pool / MC</span><span>Support / Resistance</span><span>Jarak ST</span></div>
        ${rows.map(row => {
          const pool = lpRecord(row.pool), st = lpRecord(row.scanner);
          const address = pool.address;
          if (typeof address !== 'string' || !scannerAddress.test(address)) return '';
          const distance = lpNumber(st.levelDistancePct ?? st.distancePct);
          return `<button class="scan-grid scan-row" data-lo-pool="${address}" data-title="${escAttr(pair(pool))}">
            <span><strong>${escHtml(pair(pool))}</strong><small>${format(pool.marketCapUsd, usd)} · ${pool.product === 'dlmm-pro' ? 'Pro' : 'DLMM'}</small></span>
            <span>${chartPrice(st.support ?? st.resistance)}<small>${escHtml(unit(pool))} · ${frame}</small></span>
            <span><strong class="${distance === null || Math.abs(distance) < .005 ? 'muted' : st.validSupport === true ? 'scan-positive' : ''}">${signed(distance)}</strong>
            <small>${reply.state === 'stale' || st.fresh !== true ? 'Tertunda' : format(pool.tvlUsd, usd)}</small></span></button>`;
        }).join('') || `<p class="empty muted">${reply.value ? 'Tidak ada pool untuk filter ini.' : 'ScreeningLP belum dapat dihubungi.'}</p>`}</div>
        <div class="scan-pages">${offset ? '<button data-lo-page="prev">Sebelumnya</button>' : ''}
        ${next !== null ? '<button data-lo-page="next">Berikutnya</button>' : ''}</div>`;
    } catch {
      if (id === serial) results.textContent = 'ScreeningLP belum dapat dihubungi.';
    } finally { if (id === serial) results.removeAttribute('aria-busy'); }
  }
  function update() { offset = 0; persist(); void load(); }
  function filters(trigger: HTMLButtonElement) {
    trigger.focus({ preventScroll: true });
    const select = (name: string, label: string, options: Record<string, string>, fallback = '') =>
      `<label>${label}<select name="${name}">${choices(options, chosen(name, fallback))}</select></label>`;
    const category = chosen('category', 'all');
    const modal = openModal('Filter Limit Order', `<form class="scan-filter-form"><div class="scan-form-grid">
      ${select('category', 'Preset', presets, 'all')}
      ${select('product', 'Protokol', { all: 'Semua', dlmm: 'DLMM', 'dlmm-pro': 'DLMM Pro' }, 'all')}
      ${select('quote', 'Kuotasi', { '': 'Semua', SOL: 'SOL', USDC: 'USDC', USDT: 'USDT' })}
      <label>Timeframe<select name="timeframe">${choices(frames, frame)}</select></label>
      ${select('activityWindow', 'Jendela aktivitas', { '5m': '5m', '1h': '1h', '6h': '6h', '24h': '24j' }, '24h')}
      ${select('sortDirection', 'Urutan', { '': 'Default', asc: 'Menaik', desc: 'Menurun' })}
      <label>Jarak maksimum ke support · %<input name="nearPct" data-number="decimal" inputmode="decimal" value="${escAttr(chosen('nearPct', '5'))}"></label>
      ${select('security', 'Keamanan', { any: 'Semua', 'authority-and-lock': 'Authority, konsentrasi dan lock' }, 'any')}
      </div><details><summary>Rentang metrik Limit Order</summary><div class="scan-stack">
      ${Object.entries(screeningRanges).map(([metric, label]) => `<fieldset class="scan-range"><legend>${label}</legend>
        <div class="scan-range-inputs">${['min', 'max'].map(bound => `<label>${bound === 'min' ? 'Min' : 'Maks'}
        <input name="${bound + metric}" data-number="decimal" inputmode="decimal" value="${escAttr(preferences.get(bound + metric) ?? '')}"></label>`).join('')}</div></fieldset>`).join('')}
      </div></details></form><div class="scan-filter-footer">
      <button data-cancel>Batal</button><button data-reset>Reset</button><button data-apply>Terapkan</button></div>`, { sheet: true });
    const form = modal.el.querySelector<HTMLFormElement>('form')!;
    const panel = modal.el.closest('.modal')!;
    panel.classList.add('scan-filter-sheet');
    const footer = modal.el.querySelector<HTMLElement>('.scan-filter-footer')!;
    panel.append(footer);
    let reset = false;
    footer.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = modal.close;
    footer.querySelector<HTMLButtonElement>('[data-reset]')!.onclick = () => {
      reset = true;
      for (const field of form.querySelectorAll<HTMLInputElement>('input')) field.value = field.name === 'nearPct' ? '5' : '';
      for (const field of form.querySelectorAll<HTMLSelectElement>('select')) {
        field.value = field.name === 'activityWindow' ? '24h' : field.name === 'timeframe' ? '1h' : field.options[0].value;
      }
    };
    footer.querySelector<HTMLButtonElement>('[data-apply]')!.onclick = () => form.requestSubmit();
    form.onsubmit = event => {
      event.preventDefault();
      const values = new URLSearchParams();
      try {
        for (const field of form.querySelectorAll('input,select')) {
          if (field instanceof HTMLInputElement && field.value.trim()) {
            const n = readNumber(field);
            if (n > (field.name === 'nearPct' ? 25 : 1e15)) throw Error('Angka melebihi batas filter.');
            values.set(field.name, String(n));
          } else if (field instanceof HTMLSelectElement && field.value) values.set(field.name, field.value);
        }
        for (const metric of Object.keys(screeningRanges)) {
          const min = values.get('min' + metric), max = values.get('max' + metric);
          if (min !== null && max !== null && Number(min) > Number(max)) throw Error('Min harus ≤ maks · ' + screeningRanges[metric as keyof typeof screeningRanges]);
        }
      } catch (error) {
        form.querySelector('[role="alert"]')?.remove();
        const message = document.createElement('p');
        message.role = 'alert';
        message.textContent = (error as Error).message;
        form.prepend(message);
        message.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (reset) { filter = 'near'; sort = 'distance'; }
      else if (category !== values.get('category')) {
        filter = 'all';
        sort = values.get('category') === 'early' ? 'newest' : values.get('category') === 'low-cap' ? 'marketCap' : 'volume';
        if (sort === 'marketCap' && !values.has('sortDirection')) values.set('sortDirection', 'asc');
      }
      frame = scannerFrames.find(option => option === values.get('timeframe')) ?? '1h';
      preferences = values;
      modal.close();
      update();
    };
  }
  host.onchange = event => {
    const field = event.target as HTMLSelectElement;
    if (field.matches('[data-frame]')) frame = field.value as ScannerFrame;
    else if (field.matches('[data-sort]')) sort = field.value;
    else return;
    update();
  };
  host.onclick = event => {
    const target = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!target) return;
    const data = target.dataset;
    if (data.loPool) { target.focus({ preventScroll: true }); open(data.loPool, data.title ?? 'Pool', frame); }
    else if (data.loFilter !== undefined) filters(target);
    else if (data.loView) { filter = data.loView; update(); }
    else if (data.loPage) { offset = data.loPage === 'next' ? next ?? offset : Math.max(0, offset - 25); void load(); }
    else if (data.loRefresh !== undefined) void load();
  };
  void load();
  void read(apiPath + '/coverage').then(reply => {
    if (!host.isConnected) return;
    const value = lpRecord(reply.value), worker = lpRecord(value.worker);
    const active = lpNumber(worker.activePools);
    node('coverage').textContent = reply.state === 'stale' || value.healthy === false ? 'Pemindai tertunda' :
      active === null ? '' : format(active) + ' pool dipantau';
  }).catch(() => undefined);
}
