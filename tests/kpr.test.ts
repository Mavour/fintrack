import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loanSchema, schedule, shiftMonth } from '../src/shared/kpr.js';

const fixture = () => loanSchema.parse(JSON.parse(readFileSync('docs/kpr.example.json', 'utf8')));
it('uses calendar months, amortizes across phases and recalculates at the boundary', () => {
  const p = fixture();
  p.first = '2024-09';
  const rows = schedule(p);
  expect(rows[11].period).toBe('2025-08');
  expect(rows[12].period).toBe('2025-09');
  expect(rows[12].opening.eq(rows[11].balance)).toBe(true);
  expect(rows[12].payment.gt(rows[11].payment)).toBe(true);
  expect(rows[12].interest.eq(rows[12].opening.mul(7).div(1200))).toBe(true);
  expect(shiftMonth('2026-11', 1)).toBe('2026-12');
  expect(rows.at(-1)?.balance.toNumber()).toBe(0);
});
it('reconciles a bank snapshot with explicit payment order', () => {
  const p = fixture();
  p.snapshot = { date: '2025-05-10', side: 'before', balance: 90000000, source: 'Contoh' };
  expect(schedule(p)[1].opening.toNumber()).toBe(90000000);
  p.snapshot.side = 'after';
  const rows = schedule(p);
  expect(rows[1].closing.eq(90000000)).toBe(false);
  expect(rows[2].opening.toNumber()).toBe(90000000);
  expect(rows.every((r) => !r.actual)).toBe(true);
});
it('separates principal and fees and leaves actual data intact in both simulation modes', () => {
  const p = fixture();
  p.phases = [{ from: 1, to: p.term, rate: 0, floating: false }];
  const original = JSON.stringify(p),
    base = schedule(p);
  const sc = {
    start: p.first,
    every: 0,
    extra: 12000000,
    mode: 'payment' as const,
    fixedFee: 2,
    floatFee: 3,
  };
  const lower = schedule(p, sc),
    shorter = schedule(p, { ...sc, mode: 'term' });
  expect(lower[0].interest.toNumber()).toBe(0);
  expect(lower[0].fee.toNumber()).toBe(240000);
  expect(lower[0].balance.toNumber()).toBe(106000000);
  expect(lower).toHaveLength(60);
  expect(lower[1].payment.lt(base[1].payment)).toBe(true);
  expect(shorter).toHaveLength(54);
  expect(shorter[1].payment.eq(base[1].payment)).toBe(true);
  expect(schedule(p, { ...sc, extra: 999999999 })).toHaveLength(1);
  expect(JSON.stringify(p)).toBe(original);
});
it('rejects invalid phases, negative values and insufficient payments', () => {
  const p = fixture();
  p.phases[1].from++;
  expect(() => schedule(p)).toThrow();
  p.phases[1].from -= 2;
  expect(() => schedule(p)).toThrow();
  p.phases[1].from++;
  p.paid = [{ date: '2025-04-12', period: p.first, amount: 1, interest: null, principal: null, fee: null }];
  expect(() => schedule(p)).toThrow();
  p.principal = -1;
  expect(() => schedule(p)).toThrow();
});
