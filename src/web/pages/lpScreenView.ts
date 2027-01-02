import { lpNumber, lpRecord, type LpRecord } from '../../shared/lpCenter.js';
import { mintLabel } from '../../shared/screening.js';
import { escHtml, escAttr } from '../lib/escape.js';
import { api, isApiReadPaused } from '../lib/api.js';

export const apiPath = '/api/lp-screening';
const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Makassar' });
export const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
export function format(value: unknown, formatter: Intl.NumberFormat | ((value: number) => string) = number) {
  const n = lpNumber(value);
  return n === null ? 'N/A' : typeof formatter === 'function' ? formatter(n) : formatter.format(n);
}
export function when(value: unknown) {
  const n = lpNumber(value);
  return n !== null && n > 0 && n < 8.64e12 ? date.format(n * 1000) + ' WITA' : 'N/A';
}
export function signed(value: unknown) {
  const n = lpNumber(value);
  return n === null ? 'N/A' : `${n >= .005 ? '+' : ''}${number.format(Math.abs(n) < .005 ? 0 : n)}%`;
}
export function unit(pool: LpRecord) { return typeof pool.quoteMint === 'string' ? mintLabel(pool.quoteMint) : 'N/A'; }
export function pair(pool: LpRecord) {
  if (typeof pool.name === 'string' && pool.name) {
    const sides = pool.name.split(/\s*[-/]\s*/);
    return sides.length === 2 && pool.inverted === true ? sides.reverse().join(' / ') : pool.name.replace('/', ' / ');
  }
  return typeof pool.baseMint === 'string' ? `${mintLabel(pool.baseMint)} / ${unit(pool)}` : 'Pool';
}
export function info(entries: [string, string][]) {
  return `<dl class="lp-center-stats">${entries.map(([label, value]) =>
    `<div><dt>${escHtml(label)}</dt><dd>${escHtml(value)}</dd></div>`).join('')}</dl>`;
}
export const button = (name: string, key: string, selected: boolean) =>
  `<button data-${name}="${escAttr(key)}" aria-pressed="${selected}">${escHtml(key)}</button>`;
export const choices = (values: Record<string, string>, selected: unknown) => Object.entries(values).map(([key, label]) =>
  `<option value="${escAttr(key)}" ${key === selected ? 'selected' : ''}>${escHtml(label)}</option>`).join('');
export const sourceLabel = (value: unknown) => ({
  ok: 'Tersedia', empty: 'Kosong', pending: 'Menunggu data', unsupported: 'Tidak didukung',
  timeout: 'Timeout', auth_error: 'Autentikasi gagal', stale: 'Tertunda', unavailable: 'Tidak tersedia',
  retry: 'Coba lagi',
  rate_limited: 'Dibatasi penyedia', not_found: 'Pool tidak ditemukan',
}[String(value)] ?? '');
export const stateLabel = (state: unknown) => state === 'live' ? 'Live' : state === 'cache' ? 'Cache' : state === 'stale' ? 'Data terakhir' : 'Tidak tersedia';

export async function read(path: string) {
  const response = lpRecord(await api.get(path));
  return isApiReadPaused() && response.value ? { ...response, state: 'stale' } : response;
}

export function compact(value: number) {
  const abs = Math.abs(value);
  const [divisor, suffix] = abs >= 1e9 ? [1e9, 'B'] : abs >= 1e6 ? [1e6, 'M'] : abs >= 1e3 ? [1e3, 'K'] : [1, ''];
  return (value / divisor).toLocaleString('id-ID', { maximumFractionDigits: 2 }) + suffix;
}
export const usd = (value: number) => '$' + compact(value);
