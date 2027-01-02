/* TradingView Lightweight Charts™
 * Copyright (с) 2025 TradingView, Inc. https://www.tradingview.com/
 */
import { CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, LineType,
  PriceScaleMode, createChart, type ISeriesApi, type LineData, type TickMarkFormatter, type UTCTimestamp } from 'lightweight-charts';
import { lpNumber, lpRecord, lpRows } from '../../shared/lpCenter.js';
import { scannerFrameSeconds, type ScannerFrame } from '../../shared/screening.js';

const price = new Intl.NumberFormat('id-ID', { maximumSignificantDigits: 15 });
const normalScale = new Intl.NumberFormat('id-ID', { maximumSignificantDigits: 6 });
const tinyScale = new Intl.NumberFormat('id-ID', { notation: 'scientific', maximumSignificantDigits: 4 });
export const scalePrice = (value: number) => value !== 0 && Math.abs(value) < .0001 ?
  tinyScale.format(value).replace('E', 'e') : normalScale.format(value);
export const chartPrice = (value: unknown) => {
  const number = lpNumber(value);
  return number === null ? 'N/A' : price.format(number);
};
const wita = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', day: 'numeric', month: 'short' });
const shortTime = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit' });
const tickMarkFormatter: TickMarkFormatter = (time, type) => typeof time === 'number' ?
  (type <= 2 ? shortDate : shortTime).format(time * 1000) : null;
const volumeFormat = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', notation: 'compact' });

type Bar = {
  time: UTCTimestamp; open: number; high: number; low: number; close: number; volume: number | null; live: boolean;
  level: { side: 'bullish' | 'bearish'; value: number; segment: unknown } | null;
};
export function chartRows(candles: unknown, current: unknown, legacy: unknown, frame: ScannerFrame) {
  const points = new Map(lpRows(legacy).map(row => [lpNumber(row.time), row]));
  const rows = new Map<number, Bar>();
  function add(row: ReturnType<typeof lpRecord>, live: boolean) {
    const [time, open, high, low, close, volume] = [row.time, row.open, row.high, row.low, row.close, row.volumeUsd].map(lpNumber);
    if (time === null || !Number.isSafeInteger(time) || time <= 0 || time >= 8.64e12 ||
        open === null || high === null || low === null || close === null ||
        low <= 0 || low > Math.min(open, close) || high < Math.max(open, close)) return;
    if (live && rows.has(time)) return;
    const st = lpRecord(live ? null : Object.hasOwn(row, 'supertrend') ? row.supertrend : points.get(time));
    const side = st.direction === 'bullish' || st.direction === 'bearish' ? st.direction : null;
    const value = lpNumber(st.value ?? (side === 'bullish' ? st.support : st.resistance));
    const confirmed = st.confirmedAt === undefined || st.confirmedAt === time + scannerFrameSeconds[frame];
    const level: Bar['level'] = confirmed && st.warmedUp === true && side && st.segment != null && value !== null && value > 0
      ? { side, value, segment: st.segment } : null;
    rows.set(time, { time: time as UTCTimestamp, open, high, low, close, volume: volume !== null && volume >= 0 ? volume : null, level, live } as const);
  }
  for (const row of lpRows(candles)) add(row, false);
  add(lpRecord(current), true);
  return [...rows.values()].sort((a, b) => a.time - b.time);
}

export function trendRuns(rows: ReturnType<typeof chartRows>, frame: ScannerFrame) {
  const runs: { side: 'bullish' | 'bearish'; data: LineData<UTCTimestamp>[] }[] = [];
  rows.forEach((bar, index) => {
    if (!bar.level) return;
    const previous = rows[index - 1];
    if (!previous?.level || bar.time - previous.time !== scannerFrameSeconds[frame] ||
        previous.level.side !== bar.level.side || previous.level.segment !== bar.level.segment) {
      runs.push({ side: bar.level.side, data: [] });
    }
    runs.at(-1)!.data.push({ time: bar.time, value: bar.level.value });
  });
  return runs;
}

export function mountTradingChart(host: HTMLElement, readout: HTMLElement, older: () => void) {
  const css = getComputedStyle(host);
  const token = (name: string) => css.getPropertyValue('--' + name).trim();
  const up = token('green'), down = token('red'), grid = token('border');
  const chart = createChart(host, {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: token('card') }, textColor: token('muted'), attributionLogo: true },
    grid: { vertLines: { color: grid, style: LineStyle.Dotted }, horzLines: { color: grid, style: LineStyle.Dotted } },
    rightPriceScale: { borderColor: grid, scaleMargins: { top: .08, bottom: .24 } },
    timeScale: { timeVisible: true, secondsVisible: false, borderColor: grid, barSpacing: 3, minBarSpacing: 1,
      tickMarkFormatter },
    localization: { locale: 'id-ID', timeFormatter: (time: number) => wita.format(time * 1000) + ' WITA' },
    crosshair: { mode: CrosshairMode.Normal },
    handleScroll: { vertTouchDrag: false },
  });
  const priceFormat = { type: 'custom' as const, formatter: scalePrice };
  const candle = chart.addSeries(CandlestickSeries, {
    upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false,
    priceFormat, priceLineVisible: false, lastValueVisible: false,
  });
  const volume = chart.addSeries(HistogramSeries, { priceScaleId: 'volume', priceLineVisible: false,
    lastValueVisible: false, priceFormat: { type: 'volume' } });
  volume.priceScale().applyOptions({ scaleMargins: { top: .8, bottom: 0 } });
  let lines: ISeriesApi<'Line'>[] = [], marks: ReturnType<typeof candle.createPriceLine>[] = [];
  let rows = new Map<number, ReturnType<typeof chartRows>[number]>();
  let quote = '';
  const axis = chart.timeScale();
  let updating = false;
  axis.subscribeVisibleLogicalRangeChange(range => {
    if (!updating && range && (candle.barsInLogicalRange(range)?.barsBefore ?? Infinity) < 12 && rows.size) older();
  });
  chart.subscribeCrosshairMove(event => {
    const bar = typeof event.time === 'number' ? rows.get(event.time) : undefined;
    readout.textContent = bar ? [
      wita.format(bar.time * 1000) + ' WITA', bar.live ? 'Sementara' : 'Tertutup',
      'O ' + chartPrice(bar.open), 'H ' + chartPrice(bar.high), 'L ' + chartPrice(bar.low),
      'C ' + chartPrice(bar.close) + ' ' + quote, 'Vol ' + (bar.volume === null ? 'N/A' : volumeFormat.format(bar.volume)),
      'ST ' + chartPrice(bar.level?.value),
    ].join(' · ') : '';
  });
  host.onkeydown = event => {
    const range = axis.getVisibleLogicalRange();
    if (!range) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const shift = event.key === 'ArrowLeft' ? -8 : 8;
      const next = { from: range.from + shift, to: range.to + shift };
      axis.setVisibleLogicalRange(next);
      if (shift < 0 && (candle.barsInLogicalRange(next)?.barsBefore ?? Infinity) < 12) older();
    } else if (event.key === '+' || event.key === '-') {
      const width = range.to - range.from;
      axis.setVisibleLogicalRange({ from: range.to - Math.max(8, width * (event.key === '+' ? .8 : 1.25)), to: range.to });
    } else return;
    event.preventDefault();
  };
  return {
    set(data: ReturnType<typeof chartRows>, frame: ScannerFrame, currency: string, currentPrice: number | null,
      options: { volume: boolean; trend: boolean; log: boolean }, preserve: boolean) {
      updating = true;
      const old = preserve ? axis.getVisibleLogicalRange() : null;
      const first = rows.keys().next().value;
      rows = new Map(data.map(bar => [bar.time, bar]));
      quote = currency;
      readout.textContent = '';
      for (const series of lines) chart.removeSeries(series);
      for (const mark of marks) candle.removePriceLine(mark);
      lines = [];
      marks = [];
      const close = data.at(-1)?.close ?? 1;
      const minMove = 10 ** Math.max(-16, Math.min(-2, Math.floor(Math.log10(close)) - 5));
      const scaleFormat = { ...priceFormat, minMove };
      candle.applyOptions({ priceFormat: scaleFormat });
      candle.setData(data.map(({ time, open, high, low, close, live }) => ({
        time, open, high, low, close, ...(live ? { color: token('muted'), wickColor: token('muted') } : {}),
      })));
      volume.setData(data.flatMap(bar => bar.volume === null ? [] : [
        { time: bar.time, value: bar.volume, color: (bar.close >= bar.open ? up : down) + '88' },
      ]));
      volume.applyOptions({ visible: options.volume });
      chart.priceScale('right').applyOptions({ mode: options.log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
        scaleMargins: { top: .08, bottom: options.volume ? .24 : .1 } });
      if (options.trend) {
        const runs = trendRuns(data, frame);
        for (const run of runs) {
          const series = chart.addSeries(LineSeries, { color: run.side === 'bullish' ? up : down,
            lineType: LineType.WithSteps, lineWidth: 2, pointMarkersVisible: run.data.length === 1,
            priceFormat: scaleFormat, priceLineVisible: false, lastValueVisible: run === runs.at(-1), crosshairMarkerVisible: false });
          series.setData(run.data);
          lines.push(series);
        }
      }
      if (currentPrice !== null && currentPrice > 0) marks.push(candle.createPriceLine({
        price: currentPrice, color: token('muted'), lineStyle: LineStyle.Dashed, axisLabelVisible: true,
      }));
      if (data.length) {
        const shift = first === undefined ? -1 : data.findIndex(bar => bar.time === first);
        if (old && shift >= 0) axis.setVisibleLogicalRange({ from: old.from + shift, to: old.to + shift });
        else if (data.length <= 8) axis.setVisibleLogicalRange({ from: -1.5, to: Math.max(6, data.length + 1.5) });
        else axis.setVisibleLogicalRange({ from: Math.max(0, data.length - 150), to: data.length + 2 });
      }
      updating = false;
    },
    destroy: () => chart.remove(),
  };
}
