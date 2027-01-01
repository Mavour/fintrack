import { describe, expect, it } from 'vitest';
import { lpCenterSource } from '../src/server/routes/lpCenter.js';
import { lpClosedStats } from '../src/server/services/lpCenterClosed.js';
import { closedWinRate, lpNumber, orderLifecycle } from '../src/shared/lpCenter.js';
import { indexedPriceRange } from '../src/web/lib/dlmmPriceRange.js';
import { cashflow, chartPnl, lpOverview } from '../src/web/lib/lpCenterData.js';

describe('LP Center', () => {
  const q = { wallet: '11111111111111111111111111111111', protocol: 'dlmm-pro', status: 'closed', page: 2, period: '7d' } as const;

  it('uses official DLMM Pro order detail, page, and WITA calendar routes', () => {
    expect(lpCenterSource({ ...q, resource: 'orders', pool: q.wallet })).toBe(
      `https://dlmm-pro.datapi.meteora.ag/wallets/${q.wallet}/limit_orders/closed/pools/${q.wallet}?page=2&page_size=10`);
    expect(lpCenterSource({ ...q, resource: 'calendar', month: '2027-01' })).toContain('timezone=Asia%2FMakassar');
  });

  it('requires actual numeric data and keeps fees and escrow separate from position balance', () => {
    const balances = { balance_usd: '105', dlmm: { balance_usd: 80, unclaimed_fee_usd: 3 },
      limit_orders: { balance_usd: 25, bonus_usd: 2 } };
    const performance = { pnl_usd: 23, dlmm: { realized_pnl_usd: 10, unrealized_pnl_usd: 5, total_deposit_usd: 125 },
      damm_v2: { realized_pnl_usd: 5, unrealized_pnl_usd: 3 } };
    expect(lpOverview(balances, performance, 'usd')).toMatchObject({ realized: 10, unrealized: 5, total: 15, value: 80, fees: 5, escrow: 25, roi: 12 });
    expect(lpOverview({ balance_usd: '80', dlmm: { balance_usd: null } }, {}, 'usd').value).toBeNull();
    expect(lpNumber(' ')).toBeNull();
    expect(chartPnl({ cumulative_pnl_usd: '15', dlmm: { cumulative_pnl_usd: '10' }, damm_v2: { cumulative_pnl_usd: '5' } }, 'usd', true)).toBe(10);
  });

  it('reconciles signed PnL without treating cancellations or unknowns as losses', () => {
    expect(cashflow(295.3943440523144, 2453.435256932712, 2342.068398386836, 406.7612025981902).matches).toBe(true);
    expect(cashflow(0, 100, 100, null).matches).toBeNull();
    expect([orderLifecycle(false, 0), orderLifecycle(false, 25), orderLifecycle(false, 100), orderLifecycle(true, 0), orderLifecycle(true, 25)])
      .toEqual(['OPEN', 'PARTIAL', 'FILLED_AWAITING_WITHDRAWAL', 'CANCELED', 'CLOSED']);
    expect(closedWinRate([1], [2])).toBe(50);
    expect(closedWinRate([1], [0])).toBeNull();
  });

  it('uses a log axis and reverses both bounds and signed price deltas', () => {
    const range = indexedPriceRange(1, 16, 2)!;
    expect((range.active - range.lower) / (range.upper - range.lower)).toBeCloseTo(0.25);
    expect(range.lowerPct).toBe(-50);
    expect(range.upperPct).toBe(700);
    const inverse = indexedPriceRange(1, 16, 2, true)!;
    expect(inverse.prices).toEqual([1 / 16, 1 / 2, 1]);
    expect(indexedPriceRange(1, 16, 16, false, true)?.direction).toBe('above');
    expect(indexedPriceRange(1, 16, 0.5)?.direction).toBe('below');
    expect(indexedPriceRange(0, 16, 2)).toBeNull();
  });

  it('counts only closed lifecycles in period and refuses partial coverage', async () => {
    const read = async (book: string, product: string, page: number, pool?: string) => {
      if (book !== 'positions' || product !== 'dlmm') return { data: [], pages: 0 };
      return pool ? { positions: [
        { positionAddress: 'win', closedAt: 12, pnlUsd: 8, pnlSol: -1 },
        { positionAddress: 'flat', closedAt: 10, pnlUsd: 0, pnlSol: 0 },
        { positionAddress: 'past', closedAt: 9, pnlUsd: -10, pnlSol: -10 },
      ], hasNext: false } : { pools: [{ poolAddress: 'pool', lastClosedAt: 12 }], hasNext: page < 1 };
    };
    const result = await lpClosedStats(read, 10, { dlmm: { closed_count: 2, win_count_usd: 3 } });
    expect(result).toMatchObject({ complete: true, usd: { realized: 8, wins: 1, closed: 2 }, sol: { realized: -1, wins: 0, closed: 2 } });
    expect(await lpClosedStats(read, 10, { dlmm: { closed_count: 5 } })).toEqual({ complete: false });
  });
});
