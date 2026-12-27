import type Database from 'better-sqlite3';
import { getUnifiedPortfolio } from './portfolioService.js';
import { getCachedUsdIdr } from '../providers/fxRate.js';
import { witaMonth } from '../../shared/time.js';

export interface DashboardSummary {
  valuation_coverage: ReturnType<typeof getUnifiedPortfolio>['valuation_coverage'];
  total_cash_idr: number;
  total_invested_value_idr: number;
  total_wealth_idr: number;
  income_this_month_idr: number;
  expense_this_month_idr: number;
  total_pl_idr: number;
  allocation: Array<{ label: string; value_idr: number }>;
  expense_by_category: Array<{ category: string; total_idr: number }>;
  portfolio_by_asset: Array<{ symbol: string; value_idr: number }>;
}

export function getDashboard(db: Database.Database, month?: string): DashboardSummary {
  const m = month ?? witaMonth();
  const cashRow = db
    .prepare('SELECT COALESCE(SUM(balance_idr),0) AS t FROM accounts WHERE is_active = 1')
    .get() as { t: number };
  const flowRows = db
    .prepare(
      `SELECT kind, COALESCE(SUM(amount_idr),0) AS t FROM transactions
       WHERE strftime('%Y-%m', occurred_at, '+8 hours') = ?
         AND id NOT IN (SELECT transaction_id FROM investment_withdrawals) GROUP BY kind`,
    )
    .all(m) as Array<{ kind: string; t: number }>;
  const income = flowRows.find((r) => r.kind === 'income')?.t ?? 0;
  const expense = flowRows.find((r) => r.kind === 'expense')?.t ?? 0;

  const uni = getUnifiedPortfolio(db);
  const invested = uni.total_value_idr;
  const pl = uni.floating_pl_idr;
  const byType = new Map<string, number>(Object.entries(uni.by_type));
  const byAsset: Array<{ symbol: string; value_idr: number }> = [];
  for (const v of uni.assets) {
    const val = v.current_value_idr ?? 0;
    if (val > 0) byAsset.push({ symbol: v.symbol, value_idr: val });
  }
  for (const w of uni.wallet_tokens) {
    if ((w.value_idr ?? 0) > 0) byAsset.push({ symbol: w.symbol, value_idr: w.value_idr ?? 0 });
  }
  for (const d of uni.wallet_defi) {
    if ((d.value_idr ?? 0) > 0) byAsset.push({ symbol: `LO ${d.symbol}→${d.output_symbol ?? '?'}`, value_idr: d.value_idr ?? 0 });
  }
  try {
    const rate = getCachedUsdIdr(db);
    if (rate) {
      const lps = db.prepare(
        `SELECT pair, protocol, COALESCE(position_value_usd,0) + COALESCE(unclaimed_fees_usd,0) AS v
         FROM lp_positions ORDER BY v DESC`,
      ).all() as Array<{ pair: string; protocol: string; v: number }>;
      for (const l of lps) {
        if (l.v > 0) byAsset.push({ symbol: `LP ${l.pair || l.protocol}`, value_idr: Math.round(l.v * rate) });
      }
    }
  } catch {
    // Tabel LP belum ada (DB lama).
  }

  const allocation = [
    { label: 'Kas', value_idr: cashRow.t },
    { label: 'Crypto', value_idr: byType.get('crypto') ?? 0 },
    { label: 'Saham', value_idr: byType.get('saham') ?? 0 },
    { label: 'Reksadana', value_idr: byType.get('reksadana') ?? 0 },
  ];

  const expenseRows = db
    .prepare(
      `SELECT category, SUM(amount_idr) AS total_idr FROM transactions
       WHERE kind = 'expense' AND id NOT IN (SELECT transaction_id FROM investment_withdrawals) AND strftime('%Y-%m', occurred_at, '+8 hours') = ?
       GROUP BY category ORDER BY total_idr DESC`,
    )
    .all(m) as Array<{ category: string; total_idr: number }>;

  return {
    valuation_coverage: uni.valuation_coverage,
    total_cash_idr: cashRow.t,
    total_invested_value_idr: invested,
    total_wealth_idr: cashRow.t + invested,
    income_this_month_idr: income,
    expense_this_month_idr: expense,
    total_pl_idr: pl,
    allocation,
    expense_by_category: expenseRows,
    portfolio_by_asset: byAsset,
  };
}

/** Rekam snapshot kekayaan hari ini (idempoten per hari). Dipanggil scheduler + boot. */
export function recordWealthSnapshot(db: Database.Database): void {
  try {
    db.prepare(`CREATE TABLE IF NOT EXISTS wealth_history (
      day TEXT PRIMARY KEY, total_wealth_idr INTEGER NOT NULL DEFAULT 0,
      invest_value_idr INTEGER NOT NULL DEFAULT 0, cash_idr INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL DEFAULT (datetime('now')))`)
      .run();
    const d = getDashboard(db);
    if (!d.valuation_coverage.complete) return;
    db.prepare(
      `INSERT INTO wealth_history (day, total_wealth_idr, invest_value_idr, cash_idr)
       VALUES (date('now','localtime'), ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET total_wealth_idr = excluded.total_wealth_idr,
         invest_value_idr = excluded.invest_value_idr, cash_idr = excluded.cash_idr,
         recorded_at = datetime('now')`,
    ).run(d.total_wealth_idr, d.total_invested_value_idr, d.total_cash_idr);
  } catch {
    // Snapshot tidak boleh menggagalkan boot/scheduler.
  }
}

export interface WealthPoint {
  day: string;
  total_wealth_idr: number;
  invest_value_idr: number;
  cash_idr: number;
}

/** Deret harian untuk trendline (terlama → terbaru, maks `days`). */
export function getWealthTrend(db: Database.Database, days = 90): WealthPoint[] {
  try {
    const rows = db.prepare(
      `SELECT day, total_wealth_idr, invest_value_idr, cash_idr FROM wealth_history
       ORDER BY day DESC LIMIT ?`,
    ).all(Math.max(1, Math.min(365, days))) as WealthPoint[];
    return rows.reverse();
  } catch {
    return [];
  }
}
