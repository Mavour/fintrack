import { lpNumber, lpRecord, lpRows, lpSum, type LpRecord } from '../../shared/lpCenter.js';
import type { DlmmPosition } from '../../shared/meteoraDlmm.js';

const positionKeys = ['dlmm', 'dlmm_pro'];
const orderKeys = ['limit_orders', 'dlmm_pro_limit_orders'];
const chartKeys = [...positionKeys, 'limit_order', 'dlmm_pro_limit_order'];

export function lpOverview(balance: LpRecord, performance: LpRecord, unit: 'usd' | 'sol', orderDeposit?: unknown) {
  const groups = [...positionKeys, ...orderKeys].filter(key => performance[key] != null);
  const read = (object: LpRecord, keys: string[], field: string) => lpSum(keys.map(key => lpRecord(object[key])[field]));
  const byGroup = (keys: string[], field: string) => read(balance, keys.filter(key => balance[key] != null), field);
  const officialPnl = lpNumber(performance[`pnl_${unit}`]);
  const realized = officialPnl === null ? null : read(performance, groups, `realized_pnl_${unit}`);
  const unrealized = officialPnl === null ? null : read(performance, groups, `unrealized_pnl_${unit}`);
  const total = lpSum([realized, unrealized]);
  // Portfolio performance scopes realized PnL and deposits to the selected period and adds the live book.
  // The order performance blocks omit their cost basis. Use deposits from reconciled order lifecycles.
  const hasOrders = orderKeys.some(key => {
    const group = lpRecord(performance[key]);
    return (lpSum([group.closed_orders, group.open_orders]) ?? 0) > 0;
  });
  const deposits = lpSum([read(performance, groups.filter(key => positionKeys.includes(key)), `total_deposit_${unit}`),
    hasOrders ? orderDeposit : 0]);
  const feeBlocks = [
    ...positionKeys.map(key => [key, 'unclaimed_fee']),
    ['limit_orders', 'bonus'],
    ['dlmm_pro_limit_orders', 'fee'],
  ];
  const balanceAvailable = lpNumber(balance[`balance_${unit}`]) !== null;
  return {
    realized, unrealized, total,
    roi: total !== null && deposits !== null && deposits > 0 ? total / deposits * 100 : null,
    value: balanceAvailable ? byGroup(positionKeys, `balance_${unit}`) : null,
    escrow: balanceAvailable ? byGroup(orderKeys, `balance_${unit}`) : null,
    fees: balanceAvailable ? lpSum(feeBlocks.filter(([key]) => balance[key] != null)
      .map(([key, field]) => lpRecord(balance[key])[`${field}_${unit}`])) : null,
  };
}

export function chartPnl(point: LpRecord, unit: string, cumulative = false) {
  const field = `${cumulative ? 'cumulative_' : ''}pnl_${unit}`;
  if (lpNumber(point[field]) === null) return null;
  return lpSum(chartKeys.filter(key => point[key] != null).map(key => lpRecord(point[key])[field]));
}

export function cashflow(pnl: number | null, deposit: unknown, withdrawal: unknown, fees: unknown, held = 0) {
  const cost = lpNumber(deposit);
  const returns = lpSum([withdrawal, fees, held]);
  const reconciled = cost === null || returns === null ? null : returns - cost;
  return { reconciled, matches: reconciled === null || pnl === null ? null
    : Math.abs(reconciled - pnl) <= Math.max(0.000001, Math.abs(pnl) * 0.000001) };
}

export function distributionShape(position: DlmmPosition | undefined): string {
  const distribution = position?.distribution;
  if (!position || !distribution || distribution.length !== position.upper_bin - position.lower_bin + 1) return 'Tidak diketahui';
  const values = distribution.map(({ bin, liquidity }, i) => bin === position.lower_bin + i ? lpNumber(liquidity) : null);
  if (!values.every((value): value is number => value !== null && value >= 0) || values.length < 3) return 'Tidak diketahui';
  return liquidityShape(values);
}

function liquidityShape(values: number[]): string {
  const peak = Math.max(...values);
  if (peak === 0) return 'Tidak diketahui';
  const funded = values.map(value => value > 0);
  const occupied = values.slice(funded.indexOf(true), funded.lastIndexOf(true) + 1);
  if (occupied.includes(0)) return 'Mixed';
  const tolerance = peak * 0.025;
  if (peak - Math.min(...occupied) <= tolerance) return 'Spot';
  const turns: number[] = [];
  const turningAt: number[] = [];
  for (let i = 1; i < occupied.length; i++) {
    const change = occupied[i] - occupied[i - 1];
    if (Math.abs(change) <= tolerance) continue;
    const sign = Math.sign(change);
    if (turns.at(-1) !== sign) { turns.push(sign); turningAt.push(i); }
  }
  if (turns.length === 2) return turns[0] > 0 ? 'Curve' : 'Bid-Ask';
  const widths = turningAt.slice(2).map((tick, index) => tick - turningAt[index + 1]);
  if (turns.length >= 5 && Math.max(...widths) - Math.min(...widths) <= 1) return 'Wave';
  return 'Custom';
}

export function proDistributionShape(ranges: LpRecord[], spacing: unknown): string {
  const step = lpNumber(spacing);
  if (!ranges.length || step === null || step <= 0) return 'Tidak diketahui';
  const changes = new Map<number, number>();
  for (const range of ranges) {
    const lower = lpNumber(range.lower_tick_id), upper = lpNumber(range.upper_tick_id), amount = lpNumber(range.liquidity);
    if (lower === null || upper === null || amount === null || upper <= lower || amount < 0) return 'Tidak diketahui';
    changes.set(lower, (changes.get(lower) ?? 0) + amount);
    changes.set(upper, (changes.get(upper) ?? 0) - amount);
  }
  const ticks = [...changes.keys()].sort((a, b) => a - b);
  if (ticks.length === 2) return (changes.get(ticks[0]) ?? 0) > 0 ? 'Spot' : 'Tidak diketahui';
  const count = (ticks.at(-1)! - ticks[0]) / step;
  if (!Number.isSafeInteger(count) || count > 20_000 || ticks.some(tick => (tick - ticks[0]) % step !== 0)) return 'Tidak diketahui';
  let active = 0;
  const values = Array.from({ length: count }, (_, i) => active += changes.get(ticks[0] + i * step) ?? 0);
  return liquidityShape(values);
}

export function positionMetrics(row: LpRecord, pro: boolean, closed: boolean, unit: 'usd' | 'sol') {
  const deposits = lpRecord(lpRecord(row[pro ? 'all_time_deposits' : 'allTimeDeposits']).total)[unit];
  const withdrawals = lpRecord(lpRecord(row[pro ? 'all_time_withdrawals' : 'allTimeWithdrawals']).total)[unit];
  const claimed = lpRecord(lpRecord(row[pro ? 'all_time_fees' : 'allTimeFees']).total)[unit];
  const live = lpRecord(row[pro ? 'unrealized_pnl' : 'unrealizedPnl']);
  const rewards = pro ? lpRows(row.all_time_rewards).map(reward => reward[unit === 'usd' ? 'usd' : 'amount_sol']) : [];
  const fees = ['X', 'Y'].map(side => lpRecord(live[pro ? `unclaimed_fee_token_${side.toLowerCase()}` : `unclaimedFeeToken${side}`]));
  const unclaimedRewards = ['X', 'Y'].map(side => lpRecord(live[pro ? `unclaimed_reward_token_${side.toLowerCase()}` : `unclaimedRewardToken${side}`]));
  const valueField = unit === 'usd' ? 'usd' : pro ? 'amount_sol' : 'amountSol';
  const available = closed ? null : lpSum(fees.map(fee => fee[valueField]));
  const held = closed ? 0 : lpSum([live[unit === 'usd' ? 'balances' : pro ? 'balances_sol' : 'balancesSol'],
    available, ...unclaimedRewards.map(reward => reward[valueField])]);
  const earnings = lpSum([claimed, ...rewards]);
  const pnl = !closed && !Object.keys(live).length ? null
    : lpNumber(row[pro ? `pnl_${unit}` : unit === 'usd' ? 'pnlUsd' : 'pnlSol']);
  const roi = lpNumber(deposits);
  return { deposits, withdrawals, claimed, available, pnl, roi: pnl !== null && roi !== null && roi > 0 ? pnl / roi * 100 : null,
    value: live[unit === 'usd' ? 'balances' : pro ? 'balances_sol' : 'balancesSol'],
    reconciled: held === null ? null : cashflow(pnl, deposits, withdrawals, earnings, held).matches };
}
