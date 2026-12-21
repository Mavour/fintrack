import { Decimal } from 'decimal.js';
import { z } from 'zod';

const D = Decimal.clone({ precision: 40 });
const money = z.number().int().nonnegative().safe();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const date = z.string().date();
const pct = z.number().min(0).max(100);
const months = z.number().int().min(1).max(600);
const mode = z.enum(['payment', 'term']);
export const loanSchema = z.object({
  label: z.string().trim().min(1).max(100),
  bank: z.string().trim().min(1).max(100),
  principal: money.positive(),
  first: month,
  due: z.number().int().min(1).max(31).nullable(),
  term: months,
  phases: z
    .array(z.object({ from: months, to: months, rate: pct, floating: z.boolean() }))
    .min(1)
    .max(600),
  fixedFee: pct,
  floatFee: pct,
  minimum: z.number().min(0).max(1000),
  frequency: months,
  mode,
  snapshot: z
    .object({
      date,
      side: z.enum(['before', 'after']),
      balance: money,
      source: z.string().trim().min(1).max(120),
    })
    .nullable(),
  paid: z
    .array(
      z.object({
        period: month,
        date,
        amount: money.positive(),
        principal: money.nullable(),
        interest: money.nullable(),
        fee: money.nullable(),
      }),
    )
    .max(600),
  extras: z.array(z.object({ date, amount: money.positive(), fee: money })).max(3000),
});
export type Loan = z.infer<typeof loanSchema>;
export function shiftMonth(value: string, offset: number) {
  const [year, m] = value.split('-').map(Number);
  const i = year * 12 + m - 1 + offset;
  return Math.floor(i / 12) + '-' + String((i % 12) + 1).padStart(2, '0');
}
function annuity(balance: Decimal, rate: Decimal, left: number) {
  return rate.isZero() ? balance.div(left) : balance.mul(rate).div(new D(1).minus(rate.plus(1).pow(-left)));
}
export interface Scenario {
  start: string;
  every: number;
  extra: number;
  mode: Loan['mode'];
  floating?: number;
  fixedFee: number;
  floatFee: number;
}
export function schedule(input: Loan, scenario?: Scenario) {
  const p = loanSchema.parse(input);
  let next = 1;
  for (const phase of p.phases) {
    if (phase.from !== next || phase.to < phase.from)
      throw Error('Fase bunga harus berurutan tanpa celah atau tumpang tindih.');
    next = phase.to + 1;
  }
  if (next !== p.term + 1) throw Error('Fase bunga harus mencakup seluruh tenor.');
  const end = shiftMonth(p.first, p.term - 1);
  const periods = new Set(p.paid.map((v) => v.period));
  if (periods.size !== p.paid.length) throw Error('Satu realisasi cicilan per bulan.');
  const recorded = [...periods, ...p.extras.map((v) => v.date.slice(0, 7))];
  if ([...recorded, ...(p.snapshot ? [p.snapshot.date.slice(0, 7)] : [])].some((v) => v < p.first || v > end))
    throw Error('Bulan di luar tenor.');
  if (
    scenario &&
    (!Number.isSafeInteger(scenario.extra) ||
      scenario.extra < 0 ||
      !Number.isInteger(scenario.every) ||
      scenario.every < 0 ||
      ![scenario.fixedFee, scenario.floatFee, scenario.floating ?? 0].every(
        (v) => Number.isFinite(v) && v >= 0 && v <= 100,
      ))
  )
    throw Error('Asumsi simulasi tidak valid.');
  const rows = [];
  let balance = new D(p.principal),
    target = new D(0),
    reset = true,
    sequence = 0;
  for (let i = 1; i <= p.term; i++) {
    const period = shiftMonth(p.first, i - 1);
    const snap = p.snapshot?.date.slice(0, 7) === period ? p.snapshot : null;
    if (snap?.side === 'before') {
      balance = new D(snap.balance);
      reset = true;
    }
    if (balance.isZero() && !snap && !(p.snapshot && period < p.snapshot.date.slice(0, 7))) {
      if (recorded.some((v) => v >= period)) throw Error('Ada realisasi setelah pinjaman lunas.');
      break;
    }
    const opening = balance;
    const phase = p.phases.find((v) => i >= v.from && i <= v.to)!;
    const sim = scenario && period >= scenario.start ? scenario : undefined;
    const annual = phase.floating && sim?.floating != null ? sim.floating : phase.rate;
    const rate = new D(annual).div(1200);
    if (
      reset ||
      i === phase.from ||
      (phase.floating && period === sim?.start && sim.floating !== undefined && sim.floating !== phase.rate)
    )
      target = annuity(balance, rate, p.term - i + 1);
    let interest = balance.mul(rate);
    const actual = p.paid.find((v) => v.period === period);
    const regularFee = new D(actual?.fee ?? 0);
    let payment = actual
      ? new D(actual.amount).minus(regularFee)
      : Decimal.min(target, balance.plus(interest));
    if (!actual && i === p.term) payment = balance.plus(interest);
    if (actual?.interest != null) interest = new D(actual.interest);
    else if (actual?.principal != null) interest = payment.minus(actual.principal);
    const principal = payment.minus(interest);
    if (
      interest.lt(0) ||
      principal.lt(0) ||
      (principal.isZero() && balance.gt(0)) ||
      principal.gt(balance.plus('0.000000001')) ||
      (actual?.principal != null && !principal.eq(actual.principal))
    )
      throw Error('Rincian cicilan tidak cocok atau cicilan tidak menutup bunga pada ' + period);
    balance = Decimal.max(0, balance.minus(principal));
    if (balance.lt('0.000000001')) balance = new D(0);
    const extras = p.extras.filter(
      (v) => v.date.startsWith(period) && !(snap?.side === 'before' && v.date < snap.date),
    );
    let extra = extras.reduce((sum, v) => sum.plus(v.amount), new D(0));
    if (extra.gt(balance)) throw Error('Pokok ekstra aktual melebihi saldo pada ' + period);
    balance = balance.minus(extra);
    let fee = extras.reduce((sum, v) => sum.plus(v.fee), regularFee);
    let simulated = new D(0),
      penalty = new D(0);
    if (sim && (sequence === 0 || (sim.every > 0 && sequence % sim.every === 0))) {
      simulated = Decimal.min(balance, sim.extra);
      penalty = simulated.mul(phase.floating ? sim.floatFee : sim.fixedFee).div(100);
      balance = balance.minus(simulated);
      fee = fee.plus(penalty);
    }
    if (sim) sequence++;
    reset = (extra.gt(0) && p.mode === 'payment') || (simulated.gt(0) && sim?.mode === 'payment');
    extra = extra.plus(simulated);
    const closing = balance;
    if (snap?.side === 'after') {
      const later = extras.filter((v) => v.date > snap.date).reduce((n, v) => n.plus(v.amount), new D(0));
      balance = new D(snap.balance).minus(later);
      if (balance.lt(0)) throw Error('Ekstra setelah tanggal acuan melebihi baki debet.');
      reset = true;
    }
    rows.push({
      i,
      period,
      opening,
      annual,
      payment,
      interest,
      principal,
      extra,
      fee,
      closing,
      balance,
      simulated,
      penalty,
      actual,
      extras,
    });
  }
  return rows;
}
