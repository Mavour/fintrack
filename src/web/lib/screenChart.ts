import { lpNumber, lpRows } from '../../shared/lpCenter.js';
import { scannerFrameSeconds, type ScannerFrame } from '../../shared/screening.js';

const price = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 7, useGrouping: false });
export const chartPrice = (value: unknown) => {
  const number = lpNumber(value);
  return number === null ? 'N/A' : price.format(number);
};
const time = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit' });

export function chartMarkup(candles: unknown, trend: unknown, frame: ScannerFrame, count: number, offset: number) {
  const step = scannerFrameSeconds[frame];
  const all = lpRows(candles).flatMap(row => {
    const [time, open, high, low, close, volume] = [row.time, row.open, row.high, row.low, row.close, row.volumeUsd].map(lpNumber);
    return time !== null && open !== null && high !== null && low !== null && close !== null &&
      time > 0 && low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close) ?
      [{ time, open, high, low, close, volume: volume !== null && volume >= 0 ? volume : null }] : [];
  });
  const visible = all.slice(Math.max(0, all.length - offset - count), all.length - offset);
  if (!visible.length) return { html: '<p class="muted">Riwayat candle N/A.</p>', visible: [], total: all.length };
  const points = new Map(lpRows(trend).map(row => [lpNumber(row.time), row]));
  const levels = visible.map(bar => {
    const row = points.get(bar.time);
    const side = row?.direction;
    const value = lpNumber(side === 'bullish' ? row?.support : side === 'bearish' ? row?.resistance : null);
    return row?.warmedUp === true && row.segment != null && value !== null && value > 0 ? { side, value, segment: row.segment } : null;
  });
  const min = Math.min(...visible.map(bar => bar.low), ...levels.flatMap(point => point ? [point.value] : []));
  const max = Math.max(...visible.map(bar => bar.high), ...levels.flatMap(point => point ? [point.value] : []));
  const span = max - min || max * 0.01;
  const volume = Math.max(1, ...visible.map(bar => bar.volume ?? 0));
  const spacing = 282 / visible.length;
  const x = (i: number) => 8 + spacing * (i + 0.5);
  const y = (value: number) => 158 - (value - min) / span * 142;
  const rules = Array.from({ length: 5 }, (_, i) => {
    const level = min + i * span / 4;
    return `<path class="scan-gridline" d="M4 ${y(level)}H291"/><text x="294" y="${y(level) + 3}">${price.format(level)}</text>`;
  });
  const bars = visible.map((bar, i) => {
    const open = y(bar.open), close = y(bar.close);
    const width = Math.max(1, spacing * 0.62);
    const h = bar.volume === null ? 0 : bar.volume / volume * 38;
    return `<g class="${bar.close >= bar.open ? 'scan-bull' : 'scan-bear'}"><path d="M${x(i)} ${y(bar.high)}V${y(bar.low)}"/>
      <rect x="${x(i) - width / 2}" width="${width}" y="${Math.min(open, close)}" height="${Math.max(1, Math.abs(open - close))}"/>
      <rect class="scan-volume" x="${x(i) - width / 2}" width="${width}" y="${207 - h}" height="${h}"/></g>`;
  });
  const lines = levels.flatMap((point, i) => {
    if (!point) return [];
    const next = levels[i + 1];
    const contiguous = next && next.side === point.side && next.segment === point.segment &&
      visible[i + 1].time - visible[i].time === step;
    const d = contiguous ? `M${x(i)} ${y(point.value)}H${x(i + 1)}V${y(next.value)}`
      : `M${x(i)} ${y(point.value)}h${spacing * 0.38}`;
    return [`<path class="scan-supertrend ${point.side === 'bullish' ? 'scan-bull' : 'scan-bear'}" d="${d}"/>`];
  });
  const ticks = visible.flatMap((bar, i) => i % Math.max(1, Math.ceil(visible.length / 4)) === 0 ?
    [`<text x="${Math.min(270, x(i))}" y="225">${time.format(bar.time * 1000)}</text>`] : []);
  return { total: all.length, visible, html: `<svg class="lp-center-chart scan-chart" viewBox="0 0 360 232" aria-label="Candlestick, volume, dan Supertrend" role="img">
    ${rules.join('')}${bars.join('')}${lines.join('')}${ticks.join('')}<text x="323" y="225">WITA</text></svg>` };
}
