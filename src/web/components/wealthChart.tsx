import { useId, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { motion, useReducedMotion } from 'motion/react';
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from './ui/chart.js';
import { formatCompactIdr, formatIdr, fmtDate } from '../lib/format.js';
import { isPrivat, onPrivatChange } from '../lib/state.js';
import { WITA_ZONE } from '../../shared/time.js';
import type { loadWealthTrend } from '../lib/trend.js';

type History = Awaited<ReturnType<typeof loadWealthTrend>>;
const config = { value: { label: 'Kekayaan bersih', color: 'var(--primary)' } } satisfies ChartConfig;
const percent = new Intl.NumberFormat('id-ID', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 1 });
const dateLabel = (timestamp: number) => fmtDate(new Date(timestamp).toISOString());
const axisDate = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: WITA_ZONE });

function WealthChart({ history }: { history: History }) {
  const gradient = useId();
  const privat = useSyncExternalStore(onPrivatChange, isPrivat);
  const reduceMotion = useReducedMotion();
  const points = (history ?? [])
    .map(({ day, total_wealth_idr }) => ({ timestamp: Date.parse(day), value: total_wealth_idr }))
    .filter(({ timestamp, value }) => Number.isFinite(timestamp) && Number.isFinite(value))
    .sort((a, b) => a.timestamp - b.timestamp);
  const first = points[0];
  const last = points.at(-1);
  const change = first && last && first.value > 0 ? (last.value - first.value) / first.value : null;
  const showChart = !privat && points.length >= 2;

  return (
    <>
      <header className="wealth-trend-header">
        <div>
          <h2 className="section-heading">Tren kekayaan bersih</h2>
          {last && !privat && (
            <>
              <div className="wealth-trend-value">{formatIdr(last.value)}</div>
              <p className="muted">Kas dan investasi per {dateLabel(last.timestamp)}</p>
            </>
          )}
        </div>
        {showChart && change !== null && (
          <div className="wealth-trend-change">
            <strong className={change > 0 ? 'pos' : change < 0 ? 'neg' : ''}>{percent.format(change)}</strong>
            <span className="muted">Sejak {dateLabel(first.timestamp)}</span>
          </div>
        )}
      </header>
      {showChart ? (
        <>
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.28, ease: 'easeOut' }}
          >
            <ChartContainer className="wealth-trend-plot" config={config}>
              <AreaChart data={points} accessibilityLayer margin={{ top: 12, right: 16, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-value)" stopOpacity={0.2} />
                    <stop offset="100%" stopColor="var(--color-value)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="timestamp" type="number" scale="time" domain={['dataMin', 'dataMax']}
                  tick={{ fill: 'var(--muted)' }} tickCount={5} minTickGap={32} tickFormatter={(timestamp) => axisDate.format(timestamp)} tickMargin={8} axisLine={false} tickLine={false}
                />
                <YAxis
                  width={76} tick={{ fill: 'var(--muted)' }} tickCount={4} domain={['auto', 'auto']} tickFormatter={formatCompactIdr}
                  tickMargin={8} axisLine={false} tickLine={false}
                />
                <ChartTooltip
                  isAnimationActive={false}
                  content={
                    <ChartTooltipContent
                      labelFormatter={(_, payload) => {
                        const timestamp = payload[0]?.payload?.timestamp;
                        return Number.isFinite(timestamp) ? dateLabel(timestamp) : null;
                      }}
                      formatter={(value) => <strong>{formatIdr(Number(value))}</strong>}
                    />
                  }
                />
                <Area
                  dataKey="value" type="linear" stroke="var(--color-value)" strokeWidth={2}
                  fill={`url(#${gradient})`} isAnimationActive={false}
                />
              </AreaChart>
            </ChartContainer>
          </motion.div>
          <p className="wealth-trend-footer">Snapshot harian sejak {dateLabel(first.timestamp)}. Data awal periode direkonstruksi dari transaksi dan harga tercatat.</p>
        </>
      ) : (
        <p className="wealth-trend-empty muted">
          {privat ? 'Grafik disembunyikan dalam mode privat' : history === null
            ? 'Riwayat kekayaan tidak dapat dimuat'
            : 'Grafik tersedia setelah ada dua snapshot harian'}
        </p>
      )}
    </>
  );
}

export function mountWealthChart(host: HTMLElement, history: History): () => void {
  const root = createRoot(host);
  root.render(<WealthChart history={history} />);
  return () => root.unmount();
}
