export const lpPeriods = ['1d', '7d', '30d', '1y', 'all'] as const;
export const lpResources = ['balances', 'performance', 'chart', 'calendar', 'positions', 'orders', 'range', 'closed-stats', 'pool'] as const;
export const lpProtocols = ['dlmm', 'dlmm-pro'] as const;
export const lpTimezone = 'Asia/Makassar';

export type LpRecord = Record<string, unknown>;
export interface LpRead<T = LpRecord> {
  state: 'ready' | 'stale' | 'unavailable';
  reason?: string;
  at: string | null;
  value: T | null;
}

export function lpRecord(value: unknown): LpRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as LpRecord : {};
}

export function lpRows(value: unknown): LpRecord[] {
  return Array.isArray(value) ? value.map(lpRecord) : [];
}

export function lpNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function lpSum(values: unknown[]): number | null {
  const numbers = values.map(lpNumber);
  return numbers.every((value): value is number => value !== null) ? numbers.reduce((a, b) => a + b, 0) : null;
}

export function orderLifecycle(closed: boolean, fill: number | null) {
  if (fill === null || fill < 0 || fill > 100) return closed ? 'CLOSED' : null;
  if (closed) return fill === 0 ? 'CANCELED' : 'CLOSED';
  if (fill === 100) return 'FILLED_AWAITING_WITHDRAWAL';
  return fill > 0 ? 'PARTIAL' : 'OPEN';
}

export function closedWinRate(wins: unknown[], closed: unknown[]): number | null {
  const n = lpSum(closed);
  const w = lpSum(wins);
  return n !== null && n > 0 && w !== null && w >= 0 && w <= n ? 100 * w / n : null;
}

export function cashflow(pnl: number | null, deposit: unknown, withdrawal: unknown, fees: unknown, held = 0) {
  const cost = lpNumber(deposit);
  const returns = lpSum([withdrawal, fees, held]);
  const reconciled = cost === null || returns === null ? null : returns - cost;
  return { reconciled, matches: reconciled === null || pnl === null ? null
    : Math.abs(reconciled - pnl) <= Math.max(0.000001, Math.abs(pnl) * 0.000001) };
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
