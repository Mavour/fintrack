export const lpPeriods = ['1d', '7d', '30d', '1y', 'all'] as const;
export const lpResources = ['balances', 'performance', 'chart', 'calendar', 'positions', 'orders', 'range', 'closed-stats', 'pool'] as const;
export const lpProtocols = ['dlmm', 'dlmm-pro'] as const;
export const lpTimezone = 'Asia/Makassar';

export type LpRecord = Record<string, unknown>;
export interface LpRead<T = LpRecord> {
  state: 'ready' | 'stale' | 'unavailable';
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
