import { api } from './api.js';
import { trendline, fmtDay, type TrendPoint } from '../components/trendline.js';
import { formatIdr } from './format.js';
import { isPrivat } from './state.js';

export async function loadWealthTrend() {
  type Point = { day: string; total_wealth_idr: number; invest_value_idr: number };
  try {
    const res = (await api.get('/api/wealth/trend?days=90')) as { points?: Point[] };
    return Array.isArray(res.points) ? res.points : [];
  } catch {
    return null;
  }
}

/** Kartu tren nilai portofolio dari snapshot harian (data asli, bukan estimasi).
 *  <2 titik → kartu pemberitahuan jujur (pencatatan baru dimulai). */
export async function wealthTrendCard(opts: {
  title: string;
  kind: 'total' | 'invest';
  sub: string;
  color?: string;
}): Promise<string> {
  const color = opts.color ?? '#218776';
  if (isPrivat()) return `<div class="card"><strong>${opts.title}</strong><p class="muted">Grafik disembunyikan dalam mode privat</p></div>`;
  const points = await loadWealthTrend();
  if (!points) return '';
  const pick = (p: (typeof points)[number]): number => (opts.kind === 'total' ? p.total_wealth_idr : p.invest_value_idr);
  const valid = points.filter((p) => typeof p.day === 'string' && Number.isFinite(pick(p)));
  if (valid.length < 2) {
    return `<div class="card"><strong>${opts.title}</strong><div class="empty"><div class="big">◔</div>Pencatatan harian baru dimulai — garis tren muncul setelah 2 hari data.</div></div>`;
  }
  const pts: TrendPoint[] = valid.map((p) => ({
    t: `${p.day}T00:00:00`,
    v: pick(p),
    label: `${fmtDay(`${p.day}T00:00:00`)} • ${isPrivat() ? '••••••' : formatIdr(pick(p))}`,
  }));
  const last = pts[pts.length - 1].v;
  return `<div class="card"><strong>${opts.title}</strong>
    <div class="muted" style="margin-top:8px">${opts.sub}</div>
    <div class="between" style="margin-top:4px"><span class="muted">Snapshot terakhir · ${fmtDay(`${valid[valid.length - 1].day}T00:00:00`)}</span><strong>${isPrivat() ? '••••••' : formatIdr(last)}</strong></div>
    <div style="margin-top:8px;color:var(--muted)">${trendline(pts, color)}</div>
    <div class="muted" style="margin-top:6px;font-size:12px">Snapshot lama bisa memuat valuasi sebagian.</div>
  </div>`;
}
