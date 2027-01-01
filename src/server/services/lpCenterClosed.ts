import { lpNumber, lpRecord, lpRows, lpSum, type LpRecord } from '../../shared/lpCenter.js';

export type ClosedBook = 'positions' | 'orders';
export type ClosedProduct = 'dlmm' | 'dlmm-pro';
type ReadPage = (book: ClosedBook, product: ClosedProduct, page: number, pool?: string, status?: 'open' | 'closed') => Promise<LpRecord>;

export async function lpClosedStats(read: ReadPage, cutoff: number, expected: LpRecord) {
  // Small wallets reconcile immediately. Larger histories stop at a fixed request budget.
  let budget = 32;
  const sources = await Promise.all((['dlmm', 'dlmm-pro'] as const).flatMap(product =>
    (['positions', 'orders'] as const).map(async book => {
      const classic = product === 'dlmm' && book === 'positions';
      const orders = book === 'orders';
      const groupKey = product === 'dlmm' ? orders ? 'limit_orders' : 'dlmm'
        : orders ? 'dlmm_pro_limit_orders' : 'dlmm_pro';
      const countField = orders ? 'closed_orders' : 'closed_count';
      const expectedCount = expected[groupKey] == null ? 0 : lpNumber(lpRecord(expected[groupKey])[countField]);
      const expectedOpen = expected[groupKey] == null ? 0 : lpNumber(lpRecord(expected[groupKey]).open_orders);
      const poolIds = new Set<string>();
      const rows = new Map<string, { time: number; usd: unknown; sol: unknown; depositUsd: unknown; depositSol: unknown }>();
      let complete = expectedCount !== null;

      async function scan(pool?: string) {
        for (let page = 1; ; page++) {
          if (--budget < 0) { complete = false; return; }
          const frame = await read(book, product, page, pool);
          const field = classic ? pool ? 'positions' : 'pools' : 'data';
          if (!Array.isArray(frame[field])) { complete = false; return; }
          for (const item of lpRows(frame[field])) {
            if (!pool) {
              // Pro's last activity can be an opening, so it is an upper bound on last close.
              const time = lpNumber(item.lastClosedAt ?? item.last_closed_at ?? item.last_activity_at);
              if (time !== null && time < cutoff) {
                if (classic || orders) return;
                continue;
              }
              const id = item.poolAddress ?? item.pool_address ?? lpRecord(item.pool).pool_address;
              if (typeof id !== 'string') { complete = false; continue; }
              poolIds.add(id);
              continue;
            }
            const time = lpNumber(item.closedAt ?? item.closed_at ?? item.last_closed_at);
            const id = item.positionAddress ?? item.position_address ?? item.limit_order_address;
            if (time === null || typeof id !== 'string') { complete = false; continue; }
            if (time < cutoff) continue;
            const deposits = lpRecord(lpRecord(item[classic ? 'allTimeDeposits' : 'all_time_deposits']).total);
            rows.set(orders ? `${id}:${item.opened_at_signature ?? item.opened_at ?? ''}` : id, {
              time, usd: item.pnlUsd ?? item.pnl_usd ?? item.realized_pnl_usd,
              sol: item.pnlSol ?? item.pnl_sol ?? item.realized_pnl_sol,
              depositUsd: orders ? item.total_deposit_usd : deposits.usd,
              depositSol: orders ? item.total_deposit_sol : deposits.sol,
            });
          }
          if (classic ? frame.hasNext !== true : (lpNumber(frame.pages) ?? 0) <= page) return;
        }
      }

      // An official explicit zero needs no detail fetch. Missing blocks are checked against an empty list.
      if (expected[groupKey] == null || expectedCount !== 0) {
        try {
          await scan();
          for (const pool of poolIds) {
            if (!complete || budget <= 0) { complete = false; break; }
            await scan(pool);
          }
        } catch { complete = false; }
      }
      const openCost: LpRecord[] = [];
      if (orders && expectedOpen && budget > 0) {
        try {
          for (let page = 1; --budget >= 0; page++) {
            const frame = await read('orders', product, page, undefined, 'open');
            if (!Array.isArray(frame.data)) break;
            openCost.push(...lpRows(frame.data));
            if ((lpNumber(frame.pages) ?? 0) <= page) break;
          }
        } catch { /* Keep closed coverage independent of open deposits. */ }
      }
      const openComplete = orders && lpSum(openCost.map(pool => pool.total_orders)) === expectedOpen;
      return { complete: complete && rows.size === expectedCount, rows: [...rows.values()], orders, openCost, openComplete };
    })));

  if (sources.some(source => !source.complete)) return { complete: false };
  const rows = sources.flatMap(source => source.rows).sort((a, b) => a.time - b.time);
  const byUnit = (unit: 'usd' | 'sol') => {
    const values = rows.map(row => lpNumber(row[unit]));
    if (!values.every((value): value is number => value !== null)) return null;
    const orderSources = sources.filter(source => source.orders);
    const orderDeposit = orderSources.every(source => source.openComplete) ? lpSum(orderSources.flatMap(source => [
      ...source.rows.map(row => unit === 'usd' ? row.depositUsd : row.depositSol),
      ...source.openCost.map(pool => pool[`total_deposit_${unit}`]),
    ])) : null;
    return {
      realized: lpSum(values),
      wins: values.filter(value => value > 0).length,
      closed: rows.length,
      orderDeposit,
    };
  };
  return { complete: true, usd: byUnit('usd'), sol: byUnit('sol') };
}
