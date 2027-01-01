import type Database from 'better-sqlite3';
import { amountRules, lpAlertPath, type AlertSettings, type AlertType } from '../../shared/lpAlerts.js';
import { lpNumber, lpRecord, lpRows, positionMetrics, orderLifecycle } from '../../shared/lpCenter.js';
import { mintLabel, scannerAddress } from '../../shared/screening.js';
import { alertSettings, queueAlert, readAlertState, saveAlertState } from './lpAlertStore.js';

export function sourceOutcome(error: unknown) {
  const { name, status, code } = (error ?? {}) as { name?: string; status?: number; code?: string };
  if (code === 'stale') return 'stale';
  if (name === 'TimeoutError' || status === 408 || status === 504) return 'timeout';
  if (status === 401 || status === 403) return 'auth_error';
  if (status === 405 || status === 410 || status === 501) return 'unsupported';
  if (status === 429) return 'rate_limited';
  return 'unavailable';
}

export function sourceHealth(db: Database.Database, source: string, outcome: string, now: number) {
  const key = 'health:' + source;
  db.transaction(() => {
    const previous = readAlertState<{ start: number; count: number; alerted: boolean }>(db, key + ':incident');
    const settings = alertSettings(db);
    const event = { pair: source, href: lpAlertPath + '?alerts=1', observed: now, occurred: now };
    saveAlertState(db, key + ':status', { outcome, at: now });
    if (outcome === 'ok') {
      if (previous?.alerted) queueAlert(db, { ...event, key: key + ':recovery:' + previous.start,
        type: 'recovered', body: 'Sumber kembali tersedia.' }, settings);
      if (previous) db.prepare('DELETE FROM lp_alert_state WHERE key=?').run(key + ':incident');
      return;
    }
    if (outcome === 'unsupported') return;
    const incident = previous ?? { start: now, count: 0, alerted: false };
    incident.count++;
    if (!incident.alerted && incident.count >= (settings.healthFailures ?? 3) &&
        now - incident.start >= (settings.healthGrace ?? 300) * 1000 &&
        settings.enabled && settings.types.stale !== false) {
      queueAlert(db, { ...event, key: key + ':incident:' + incident.start, type: 'stale',
        body: 'Periksa status sumber data dan koneksi worker.' }, settings);
      incident.alerted = true;
    }
    saveAlertState(db, key + ':incident', incident);
  }).immediate();
}

type Context = { key: string; pair: string; href: string; occurred: number; observed: number };
type Signal = { active: boolean; at: number; sentAt?: number };
export function trigger(db: Database.Database, c: Context, type: AlertType, active: boolean,
  body: string, settings: AlertSettings, initial = false, urgent = false) {
  const key = `signal:${c.key}:${type}`;
  const previous = readAlertState<Signal>(db, key);
  if (previous && previous.at > c.observed) return;
  let sentAt = previous?.sentAt;
  if (active && (previous ? !previous.active : initial) &&
      (urgent || sentAt === undefined || c.observed - sentAt >= settings.cooldown * 1000)) {
    queueAlert(db, { ...c, key: `${key}:${c.occurred}`, type, body }, settings);
    sentAt = c.observed;
  }
  if (previous?.active !== active || previous.at !== c.observed) saveAlertState(db, key, { active, at: c.observed, sentAt });
}

export function rangeSignals(db: Database.Database, c: Context, settings: AlertSettings,
  low: number, high: number, current: number, quote: string, exclusive = false) {
  if (![low, high, current].every(n => Number.isFinite(n) && n > 0) || low > high) return;
  const previous = readAlertState<string>(db, 'range:' + c.key);
  const state = current < low ? 'down' : (exclusive ? current >= high : current > high) ? 'up' : 'inside';
  const body = `Harga ${current.toPrecision(8)} ${quote} · Rentang ${low.toPrecision(8)}–${high.toPrecision(8)} ${quote}`;
  if (previous && previous !== state) queueAlert(db, { ...c, key: `range:${c.key}:${state}:${c.occurred}`,
    type: state === 'inside' ? 'range_back' : state === 'up' ? 'range_up' : 'range_down', body }, settings);
  if (previous !== state) saveAlertState(db, 'range:' + c.key, state);
  for (const [type, distance] of [
    ['range_near_low', (1 - low / current) * 100], ['range_near_high', (high / current - 1) * 100],
  ] as const) proximity(db, c, type, distance, settings.rangePct, body, settings, state === 'inside');
}

export function proximity(db: Database.Database, c: Context, type: AlertType, distance: number,
  threshold: number, body: string, settings: AlertSettings, eligible = true) {
  const previous = readAlertState<Signal>(db, `signal:${c.key}:${type}`);
  trigger(db, c, type, eligible && distance >= 0 && distance <= threshold + (previous?.active ? settings.hysteresis : 0),
    body, settings, true);
}

export function pnlSignals(db: Database.Database, c: Context, settings: AlertSettings, row: Record<string, unknown>, pro: boolean) {
  const stamp = lpNumber(row[pro ? 'updated_at' : 'updatedAt']);
  if (stamp === null || !fresh(c.observed, stamp * 1000, 120_000)) return;
  for (const rule of amountRules) {
    const threshold = settings[rule];
    if (threshold === null) continue;
    const unit = settings.units?.[rule] ?? settings.unit;
    const exposure = positionMetrics(row, pro, false, unit === 'sol' ? 'sol' : 'usd');
    if (exposure.reconciled !== true) continue;
    const cost = lpNumber(exposure.deposits);
    const fx = unit === 'idr' ? db.prepare("SELECT rate FROM fx_cache WHERE pair='USDIDR' AND fetched_at >= datetime('now','-1 day')").get() as
      { rate: number } | undefined : undefined;
    const rate = unit === 'idr' ? fx?.rate : 1;
    const amount = rule === 'fee' ? exposure.available : exposure.pnl;
    if (amount === null || !rate || !Number.isFinite(rate) || rate <= 0) continue;
    const value = unit === 'pct' ? cost === null || cost <= 0 ? null : amount / cost * 100 : amount * rate;
    if (value === null || !Number.isFinite(value)) continue;
    const quote = unit === 'pct' ? '%' : unit.toUpperCase();
    const adjusted = { ...c, occurred: stamp * 1000, key: c.key + ':' + unit };
    const type = { takeProfit: 'take_profit', stopLoss: 'stop_loss', trailing: 'trailing', fee: 'fee' }[rule] as AlertType;
    let metric = rule === 'stopLoss' ? -value : value;
    if (rule === 'trailing') {
      const peakKey = 'peak:' + adjusted.key;
      const peak = readAlertState<{ value: number; at: number }>(db, peakKey);
      if (peak && peak.at >= adjusted.occurred) continue;
      const max = Math.max(peak?.value ?? value, value);
      saveAlertState(db, peakKey, { value: max, at: adjusted.occurred });
      metric = max - value;
    }
    const previous = readAlertState<Signal>(db, 'signal:' + adjusted.key + ':' + type);
    const rearm = previous?.active ? unit === 'pct' ? settings.hysteresis : threshold * .005 : 0;
    const label = rule === 'fee' ? 'Fee tersedia' : rule === 'trailing' ? 'Drawdown' : unit === 'pct' ? 'ROI' : 'PnL';
    trigger(db, adjusted, type, metric >= threshold - rearm,
      label + ' ' + (rule === 'stopLoss' ? value : metric).toPrecision(6) + ' ' + quote, settings, true,
      rule === 'stopLoss' || rule === 'trailing');
  }
}

export function orderSignals(db: Database.Database, c: Context, settings: AlertSettings,
  fill: number, closed: boolean, price: string) {
  if (!Number.isFinite(fill) || fill < 0 || fill > 100) return;
  const state = orderLifecycle(closed, fill);
  const key = 'order:' + c.key;
  const previous = readAlertState<{ state: string | null; fill: number }>(db, key);
  if (previous && ['CANCELED', 'CLOSED'].includes(previous.state ?? '')) return;
  if (closed && !previous) return;
  if (!closed && previous && fill < previous.fill) return;
  const types: AlertType[] = state === 'PARTIAL' ? ['order_partial'] : state === 'FILLED_AWAITING_WITHDRAWAL' ?
    ['order_full', 'order_withdraw'] : state === 'CLOSED' ? ['order_close'] : state === 'CANCELED' ? ['order_cancel'] : [];
  if ((previous && previous.state !== state) || (!previous && state === 'FILLED_AWAITING_WITHDRAWAL')) {
    for (const type of types) queueAlert(db, { ...c, key: `${key}:${type}:${c.occurred}`, type,
      body: `Terisi ${fill}%${price ? ' · ' + price : ''}` }, settings);
  }
  if (previous?.state !== state || previous.fill !== fill) saveAlertState(db, key, { state, fill });
}

export function fresh(now: number, at: number, window: number) {
  return Number.isFinite(at) && at > 0 && at <= now + 5000 && now - at <= window;
}

const scannerTypes = ['near_support', 'support_touch', 'support_break', 'support_reclaim', 'trend_flip', 'proximity_exit'] as const;
export function consumeScannerEvents(db: Database.Database, page: Record<string, unknown>, now: number) {
  return db.transaction(() => {
    const after = readAlertState<number>(db, 'scanner:cursor') ?? 0;
    const next = page.nextAfter;
    if (!Array.isArray(page.data) || typeof next !== 'number' || !Number.isSafeInteger(next) || next < after) {
      throw new Error('Invalid scanner cursor');
    }
    let last = after;
    for (const event of lpRows(page.data)) {
      const { id, poolAddress, baseMint, quoteMint, timeframe, type } = event;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= last || id > next) throw new Error('Invalid scanner event order');
      last = id;
      if (typeof poolAddress !== 'string' || !scannerAddress.test(poolAddress) ||
          typeof baseMint !== 'string' || !scannerAddress.test(baseMint) ||
          typeof quoteMint !== 'string' || !scannerAddress.test(quoteMint)) continue;
      if (!scannerTypes.includes(type as typeof scannerTypes[number])) continue;
      const watchAt = readAlertState<number>(db, 'watch:' + poolAddress);
      const at = Number(event.detectedAt) * 1000;
      const source = Number(event.priceObservedAt) * 1000;
      const price = lpNumber(event.price);
      if (price === null || price <= 0 || event.fresh !== true || event.priceFresh !== true ||
          !fresh(at, source, 120_000) || !fresh(now, at, 120_000) || !fresh(now, source, 120_000)) continue;
      const settings = alertSettings(db, 'pool:' + poolAddress);
      const distance = lpNumber(event.distancePct);
      const label = mintLabel(quoteMint);
      const body = `Harga ${price.toPrecision(8)} ${label} · ${String(timeframe)}${distance === null ? '' : ` · Jarak ${distance.toFixed(2)}%`}`;
      const c = { key: `scanner:${id}`, pair: `${mintLabel(baseMint)}/${label}`, body, occurred: at, observed: source,
        href: lpAlertPath + '?' + new URLSearchParams({ pool: poolAddress, timeframe: String(timeframe) }) };
      if (watchAt && at >= watchAt) {
        if (type === 'near_support' && distance !== null && distance <= 0 && fresh(now, source, 120_000)) {
          proximity(db, { ...c, key: poolAddress + ':' + timeframe, observed: at }, 'near_support',
            -distance, settings.supportPct, body, settings);
        } else if (type === 'proximity_exit') {
          trigger(db, { ...c, key: poolAddress + ':' + timeframe, observed: at }, 'near_support', false, body, settings);
        } else if (type !== 'near_support') queueAlert(db, { ...c, type: type as AlertType }, settings);
      }
      if (type === 'near_support' && distance !== null && distance <= 0 && -distance <= settings.supportPct &&
          settings.types.new_pool === true && !watchAt) queueAlert(db, { ...c, key: c.key + ':new', type: 'new_pool' }, settings);
    }
    if (last !== next) throw new Error('Incomplete scanner event page');
    saveAlertState(db, 'scanner:cursor', next);
  }).immediate();
}

export function watchSignals(db: Database.Database, address: string, detail: Record<string, unknown>, now: number) {
  const pool = lpRecord(detail.pool);
  const info = lpRecord(detail.scanner);
  const price = lpNumber(info.price);
  const distance = lpNumber(info.distancePct);
  const observed = Number(info.priceObservedAt) * 1000;
  if (pool.address !== address || typeof pool.quoteMint !== 'string' || typeof pool.baseMint !== 'string' ||
      info.fresh !== true || price === null || price <= 0 || !fresh(now, observed, 120_000)) return;
  const quote = mintLabel(pool.quoteMint);
  const ctx = { key: address + ':' + info.timeframe, pair: typeof pool.name === 'string' ? pool.name : mintLabel(pool.baseMint) + '/' + quote,
    occurred: observed, observed, href: lpAlertPath + '?' + new URLSearchParams({ pool: address, timeframe: String(info.timeframe) }) };
  proximity(db, ctx, 'near_support', -(distance ?? 0), alertSettings(db, 'pool:' + address).supportPct,
    `Harga ${price.toPrecision(8)} ${quote} · Jarak ${distance?.toFixed(2) ?? 'N/A'}%`, alertSettings(db, 'pool:' + address),
    info.validSupport === true && distance !== null);
}
