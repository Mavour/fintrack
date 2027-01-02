import { lpRecord, type LpRecord } from '../../shared/lpCenter.js';
import { scannerFrames } from '../../shared/screening.js';
import { openModal } from '../components/modal.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { readNumber } from '../lib/numericInput.js';

export type ScreenMode = 'dlmm' | 'limit-order';
export type Bounds = { min?: number; max?: number };
export type ScreenConfig = {
  lane?: string; quote?: string; product?: string; sort: string; direction: string; launchpad?: string;
  feePeriod: string; whale?: string; minWhales?: number; timeframe?: string; nearPct?: number; trend?: string;
  ranges?: Record<string, Bounds>; flags?: Record<string, boolean>;
};
export const windows = { '5m': '5m', '1h': '1h', '6h': '6h', '24h': '24j' };
export const presetNames = { 'top-volume': 'Top Volume', 'early-coins': 'Early Coins', 'low-cap': 'Low Cap',
  farming: 'Farming', semua: 'Semua', custom: 'Custom' };
export const defaultScreen = (mode: ScreenMode): ScreenConfig => mode === 'dlmm' ?
  { sort: 'volumeUsd_1h', direction: 'desc', feePeriod: '24h' } :
  { timeframe: '1h', sort: 'distancePct', direction: 'asc', feePeriod: '24h' };

const groups = ['Dasar', 'Token', 'Holder', 'Pool & Farming'] as const;
const ranges: Record<string, [number, string, string?]> = {
  tokenAgeSec: [1, 'Umur token', 'detik'], tokenLiquidityUsd: [1, 'Likuiditas token', 'USD'],
  marketCapUsd: [1, 'Market cap', 'USD'], fdvUsd: [1, 'FDV', 'USD'], athMarketCapUsd: [1, 'ATH market cap', 'USD'],
  tokenTotalFeesSol: [1, 'Total Fees', 'SOL'], holderCount: [2, 'Holder'], organicScore: [2, 'Skor organik'],
  top10Pct: [2, 'Top 10 holder', '%'], devBalancePct: [2, 'Saldo developer', '%'],
  insiderPct: [2, 'Insider', '%'], sniperPct: [2, 'Sniper', '%'], bundlerPct: [2, 'Bundler', '%'],
  poolAgeSec: [3, 'Umur pool', 'detik'], tvlUsd: [3, 'TVL', 'USD'],
  activeLiquidityUsd: [3, 'Likuiditas aktif pool', 'USD'], feeTvl24hPct: [3, 'Fee / TVL 24j', '%'],
  poolFeesSol: [3, 'Fee LP Pool', 'SOL'], poolFeesUsd: [3, 'Fee LP Pool', 'USD'],
  baseFeePct: [3, 'Fee dasar', '%'], dynamicFeePct: [3, 'Fee dinamis', '%'], totalFeePct: [3, 'Tarif total Pro', '%'],
  binStepBps: [3, 'Bin step', 'bps'], tickSpacing: [3, 'Tick spacing Pro'],
};
for (const [window, period] of Object.entries(windows)) {
  for (const [key, label, unit] of [
    ['volumeUsd', 'Volume pool', 'USD'], ['swapCount', 'TXs pool', ''],
    ['buyCount', 'Beli', 'TXs'], ['sellCount', 'Jual', 'TXs'], ['uniqueTraders', 'Trader unik', ''],
    ['organicVolumeUsd', 'Volume organik token', 'USD'],
  ]) ranges[key + '_' + window] = [key === 'organicVolumeUsd' ? 2 : 1, label + ' ' + period, unit];
}

const flags: Record<string, string> = {
  mintAuthorityDisabled: 'Mint authority dicabut', freezeAuthorityDisabled: 'Freeze authority dicabut',
  blacklistAuthorityDisabled: 'Blacklist authority dicabut', migrated: 'Migrasi', washTrading: 'Wash trading',
  hasSocial: 'Memiliki sosial', hasAvatar: 'Memiliki avatar', originalSocial: 'Sosial asli',
  originalAvatar: 'Avatar asli', burned: 'Burnt', devBurned: 'Dev burn', devSoldAll: 'Dev jual semua', devHolding: 'Dev masih pegang',
};
export const reasonLabel = (key: string) => ranges[key]?.[1] ?? flags[key] ?? ({
  outside_catalog: 'Di luar katalog', product: 'Produk', quote: 'Kuotasi', lane: 'Kategori discovery', launchpad: 'Launchpad',
  whale: 'Filter whale', supertrend_unavailable: 'Supertrend N/A', limit_order_capability: 'Dukungan limit order',
  proximity: 'Jarak Supertrend', trend: 'Arah Supertrend',
} as Record<string, string>)[key] ?? 'Kriteria screening';

export const choices = (values: Record<string, string>, selected: unknown) => Object.entries(values).map(([key, label]) =>
  `<option value="${escAttr(key)}" ${key === selected ? 'selected' : ''}>${escHtml(label)}</option>`).join('');
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const options = (value: unknown) => Object.fromEntries(strings(value).map(key => [key, key]));
export const sortChoices = (capabilities: LpRecord, mode: ScreenMode, window: string) => {
  const unsupported = strings(capabilities.unavailable);
  const available = strings(capabilities.sorts);
  const known = {
    ['volumeUsd_' + window]: 'Volume', ['swapCount_' + window]: 'TXs', marketCapUsd: 'Market cap', poolAgeSec: 'Umur pool',
    tvlUsd: 'TVL', feeTvl24hPct: 'Fee / TVL', holderCount: 'Holder', whaleCount: 'Whale',
  };
  const sorts = mode === 'dlmm' ? known : { distancePct: 'Jarak ST', ...known };
  return Object.fromEntries(Object.entries(sorts).filter(([key]) => (!available.length || available.includes(key)) && !unsupported.includes(key)));
};

export function editScreen(mode: ScreenMode, config: ScreenConfig, selectedPreset: string, caps: LpRecord, measured: Set<string>,
  apply: (config: ScreenConfig, preset: string) => void) {
  const unavailable = strings(caps.unavailable);
  const feeKey = (key: string, period: unknown) => key + ':' + period;
  const canUse = (key: string, family: 'ranges' | 'flags', period = config.feePeriod) =>
    strings(caps[family]).includes(key) && !unavailable.includes(key) &&
    (!/^poolFees/.test(key) || measured.has(feeKey(key, period)));
  const renderRange = (key: string, label: string, unit?: string) => {
    const fee = key === 'poolFeesUsd' || key === 'poolFeesSol';
    const enabled = canUse(key, 'ranges');
    const range = enabled ? config.ranges?.[key] : undefined;
    const note = key === 'tokenTotalFeesSol' ? 'GMGN · Token · Periode N/A' :
      fee ? 'Meteora · LP & maker · ' + (key === 'poolFeesSol' ? 'Ekuivalen SOL via Jupiter' : 'USD') : '';
    return `<fieldset class="scan-range" data-metric="${key}" ${enabled ? '' : 'disabled'}><legend>${label}${unit ? ' · ' + unit : ''}
        <small>${note}${!enabled ? (note ? ' · ' : '') + 'Tidak tersedia' : ''}</small></legend>
      <div class="scan-range-inputs">${[['min', 'Min'], ['max', 'Maks']].map(([bound, name]) =>
        `<label>${name}<input name="${key}:${bound}" aria-label="${label} ${name}" data-number="decimal" inputmode="decimal"
          placeholder="${key === 'tokenTotalFeesSol' && enabled && bound === 'min' ? '30' : '—'}" value="${escAttr(range?.[bound as keyof Bounds] ?? '')}"></label>`).join('')}</div></fieldset>`;
  };
  const renderSelect = (name: string, label: string, values: Record<string, string>, selected: unknown, enabled = true) =>
    `<label>${label}<select name="${name}" ${enabled ? '' : 'disabled'}>${enabled ? choices(values, selected) : '<option>Tidak tersedia</option>'}</select></label>`;
  const presets = strings(lpRecord(caps.presets)[mode]);
  const availablePresets = Object.fromEntries(Object.entries(presetNames).filter(([key]) =>
    key === 'custom' || key === 'semua' || presets.includes(key)));
  const body = `<form class="scan-filter-form">
    <div class="scan-segment scan-filter-tabs" aria-label="Kategori filter">${groups.map((group, i) =>
      `<button type="button" data-filter-group="${i}" aria-pressed="${i === 0}">${group}</button>`).join('')}</div>
    <div class="scan-preset">${renderSelect('preset', 'Preset', availablePresets, selectedPreset)}</div>
    ${groups.map((_, i) => `<section class="scan-filter-panel" data-filter-panel="${i}" ${i ? 'hidden' : ''}>
      ${i === 0 ? `<div class="scan-form-grid">
        ${renderSelect('quote', 'Kuotasi', { all: 'Semua', ...options(caps.quote) }, config.quote ?? 'all', strings(caps.quote).length > 0)}
        ${renderSelect('product', 'Produk', { all: 'Semua', ...options(caps.product) }, config.product ?? 'all', strings(caps.product).length > 0)}
        <label>Launchpad<input name="launchpad" maxlength="80" value="${escAttr(config.launchpad ?? '')}"></label>
        ${mode === 'limit-order' ? `${renderSelect('trend', 'Arah Supertrend', { bullish: 'Bullish', bearish: 'Bearish', all: 'Semua' }, config.trend ?? 'bullish')}
          <label>Jarak maks. ST · %<input name="nearPct" data-number="decimal" inputmode="decimal" placeholder="5" value="${escAttr(config.nearPct ?? '')}"></label>` : ''}
      </div><div class="scan-form-grid">${Object.entries(flags).map(([key, label]) => renderSelect('flag:' + key, label,
        { '': 'Semua', true: 'Ya', false: 'Tidak' }, config.flags?.[key] === undefined ? '' : String(config.flags[key]), canUse(key, 'flags'))).join('')}</div>` : ''}
      ${i === 3 ? renderSelect('feePeriod', 'Periode Fee LP Pool', options(caps.feePeriods), config.feePeriod, strings(caps.feePeriods).length > 0) : ''}
      ${Object.entries(ranges).filter(([, [group]]) => group === i).map(([key, [, label, unit]]) => renderRange(key, label, unit)).join('')}
    </section>`).join('')}
    <div class="scan-form-grid scan-whale-filter">
      ${renderSelect('whale', 'Whale', { all: 'Semua', favourite: 'Favourite', observed: 'Observed', both: 'Keduanya (OR)' }, config.whale ?? 'all')}
      <label>Min wallet whale unik<input name="minWhales" data-number inputmode="numeric" placeholder="0" value="${escAttr(config.minWhales ?? '')}"></label>
    </div><p role="status" data-filter-status></p></form>
    <div class="scan-filter-footer"><button type="button" data-cancel>Batal</button><button type="button" data-reset>Reset</button>
      <button type="button" data-apply>Terapkan</button></div>`;
  const modal = openModal(mode === 'dlmm' ? 'Filter DLMM' : 'Filter Limit Order', body, { sheet: true });
  const panel = modal.el.closest<HTMLElement>('.modal')!;
  panel.classList.add('scan-filter-sheet');
  const footer = modal.el.querySelector<HTMLElement>('.scan-filter-footer')!;
  panel.append(footer);
  footer.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = modal.close;
  const form = modal.el.querySelector<HTMLFormElement>('form')!;
  const select = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
  const report = (message: string) => { form.querySelector('[data-filter-status]')!.textContent = message; };
  modal.el.onclick = event => {
    const group = (event.target as Element).closest<HTMLButtonElement>('[data-filter-group]')?.dataset.filterGroup;
    if (group === undefined) return;
    form.querySelectorAll<HTMLElement>('[data-filter-panel]').forEach(section => { section.hidden = section.dataset.filterPanel !== group; });
    form.querySelectorAll<HTMLButtonElement>('[data-filter-group]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.filterGroup === group));
    });
  };
  let configBase = config;
  let automatic = false;
  const displayNumber = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 20 });
  function setPreset(preset: string, changePeriod = true) {
    automatic = true;
    form.reset();
    const defaults = defaultScreen(mode);
    configBase = { ...defaults, ...(changePeriod ? {} : { feePeriod: config.feePeriod }) };
    if (preset === 'top-volume' && mode === 'dlmm') configBase.lane = 'high-volume';
    if (preset === 'early-coins') Object.assign(configBase, { lane: 'early', sort: 'poolAgeSec', direction: 'asc' });
    if (preset === 'low-cap') configBase.lane = 'low-cap';
    if (preset === 'farming') configBase.sort = 'feeTvl24hPct';
    const controls = form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select');
    for (const control of controls) {
      const name = control.name;
      control.value = control instanceof HTMLSelectElement ? control.options[0]?.value ?? '' : '';
      if (name === 'feePeriod' && !control.disabled) control.value = configBase.feePeriod;
    }
    select('preset').value = preset;
    updateFees();
    const max = select('marketCapUsd:max');
    if (preset === 'low-cap' && !max.matches(':disabled')) max.value = displayNumber.format(3_000_000);
    report('');
    automatic = false;
  }
  function updateFees() {
    const period = select('feePeriod').disabled ? configBase.feePeriod : select('feePeriod').value;
    for (const key of ['poolFeesUsd', 'poolFeesSol']) {
      const fieldset = form.querySelector<HTMLFieldSetElement>('[data-metric="' + key + '"]')!;
      fieldset.disabled = !canUse(key, 'ranges', period);
      const source = key === 'poolFeesSol' ? 'Meteora · Ekuivalen SOL via Jupiter' : 'Meteora · LP & maker';
      fieldset.querySelector('small')!.textContent = source + ' · ' + periodLabel(period) + (fieldset.disabled ? ' · Tidak tersedia' : '');
      if (fieldset.disabled) fieldset.querySelectorAll('input').forEach(input => { input.value = ''; });
    }
  }
  updateFees();
  form.oninput = event => {
    if (!automatic && (event.target as HTMLInputElement).name !== 'preset') select('preset').value = 'custom';
  };
  form.onchange = event => {
    const name = (event.target as HTMLSelectElement).name;
    if (name === 'preset' && select('preset').value !== 'custom') setPreset(select('preset').value);
    if (name === 'feePeriod') updateFees();
  };
  footer.querySelector<HTMLButtonElement>('[data-reset]')!.onclick = () => setPreset('semua');
  footer.querySelector<HTMLButtonElement>('[data-apply]')!.onclick = () => form.requestSubmit();
  form.onsubmit = event => {
    event.preventDefault();
    const next: ScreenConfig = { ...configBase, ranges: {}, flags: {} };
    const controls = form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select');
    const number = (input: HTMLInputElement, max = 1e15) => {
      const n = readNumber(input);
      if (n > max) throw new Error((input.getAttribute('aria-label') ?? input.labels?.[0]?.textContent) + ' melebihi batas.');
      return n;
    };
    try {
      for (const control of controls) {
        if (control.matches(':disabled') || control.name === 'preset') continue;
        const [key, bound] = control.name.split(':');
        const value = control.value.trim();
        if (control instanceof HTMLSelectElement) {
          if (key === 'flag') {
            if (value) next.flags![bound] = value === 'true';
          } else if (key === 'quote' || key === 'product' || key === 'whale' || key === 'feePeriod' || key === 'trend') next[key] = value;
        } else if (bound && value) {
          (next.ranges![key] ??= {})[bound as keyof Bounds] = number(control);
        } else if (key === 'minWhales') next.minWhales = value ? number(control, 10000) : 0;
        else if (key === 'nearPct') next.nearPct = value ? number(control, 25) : undefined;
        else if (key === 'launchpad') next.launchpad = value || undefined;
      }
      for (const [key, { min, max }] of Object.entries(next.ranges!)) {
        if (min !== undefined && max !== undefined && min > max) throw new Error('Min harus ≤ maks · ' + reasonLabel(key));
      }
      apply(next, select('preset').value);
      modal.close();
    } catch (error) { report((error as Error).message); }
  };
}

export function periodLabel(value: string) { return value === 'lifetime' ? 'Sejak pool dibuat' : value === '24h' ? '24j' : value; }
