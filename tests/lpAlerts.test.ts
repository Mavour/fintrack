import Database from 'better-sqlite3';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/server/db/database.js';
import { alertDefaults } from '../src/shared/lpAlerts.js';
import { consumeScannerEvents, orderSignals, pnlSignals, rangeSignals, sourceHealth } from '../src/server/services/lpAlertSignals.js';
import { alertSettings, drainPush, queueAlert, readAlertState } from '../src/server/services/lpAlertStore.js';
import { chartRows, scalePrice, trendRuns } from '../src/web/lib/screenChart.js';
import { signed } from '../src/web/pages/lpScreenView.js';
import { scannerClient } from '../src/server/providers/screening.js';
import { registerScreeningRoutes } from '../src/server/routes/screening.js';
import { createSession, setPasswordHash } from '../src/server/routes/auth.js';

let db: Database.Database;
const now = 1_798_796_659_000;
const pool = 'HTvjzsfX3yU6BUodCjZ5vZkUrAxMDTrBs3CJaq43ashR';
const baseMint = 'So11111111111111111111111111111111111111112';
const quoteMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const context = (key: string, step = 0) => ({ key, pair: 'SOL/USDC', href: '/#/portofolio/lp-center',
  occurred: now + step, observed: now + step });
const types = () => db.prepare('SELECT type FROM lp_alert_events ORDER BY id').pluck().all();

beforeEach(() => { db = new Database(':memory:'); runMigrations(db); });
afterEach(() => db.close());

describe('LP alerts', () => {
  it('deduplicates range transitions and reports both boundaries and re-entry', () => {
    const exchange = (current: number, offset: number) =>
      rangeSignals(db, context('LP', offset), alertDefaults, 100, 110, current, 'USDC');
    exchange(105, 0);
    exchange(101, 1000);
    exchange(99, 2000);
    exchange(99, 3000);
    exchange(105, 4000);
    exchange(109, 5000);
    exchange(111, 6000);
    expect(types()).toEqual(['range_near_low', 'range_down', 'range_back', 'range_near_high', 'range_up']);
  });

  it('requires both a fresh position snapshot and reconciled flows for net PnL', () => {
    const row = { updatedAt: now / 1000, pnlUsd: 25, allTimeDeposits: { total: { usd: 100 } },
      allTimeWithdrawals: { total: { usd: 10 } }, allTimeFees: { total: { usd: 3 } },
      unrealizedPnl: { balances: 110, unclaimedFeeTokenX: { usd: 2 }, unclaimedFeeTokenY: { usd: 0 },
        unclaimedRewardTokenX: { usd: 0 }, unclaimedRewardTokenY: { usd: 0 } } };
    const settings = { ...alertDefaults, takeProfit: 20 };
    pnlSignals(db, context('LP', 200_000), settings, row, false);
    pnlSignals(db, context('LP'), settings, { ...row, pnlUsd: 30 }, false);
    expect(types()).toEqual([]);
    pnlSignals(db, context('LP'), settings, row, false);
    expect(types()).toEqual(['take_profit']);
  });

  it('tracks partial and full fills, withdrawal, cancellation and closure', () => {
    const sample = (key: string, fill: number, closed: boolean, t: number) =>
      orderSignals(db, context(key, t), alertDefaults, fill, closed, 'Target 1.2 SOL');
    sample('a', 0, false, 0);
    sample('a', 50, false, 1000);
    sample('a', 50, false, 2000);
    sample('a', 100, false, 3000);
    sample('a', 100, true, 4000);
    sample('a', 100, false, 5000);
    sample('b', 0, false, 0);
    sample('b', 0, true, 1000);
    expect(types()).toEqual(['order_partial', 'order_full', 'order_withdraw', 'order_close', 'order_cancel']);
  });

  it('commits the scanner cursor with distinct fresh transitions and recovers after an inconsistent page', () => {
    db.prepare('INSERT INTO lp_alert_state VALUES (?,?)').run('watch:' + pool, JSON.stringify(now - 5000));
    const event = { poolAddress: pool, baseMint, quoteMint, timeframe: '1h', detectedAt: now / 1000,
      priceObservedAt: now / 1000, price: 60.38, distancePct: -2, priceFresh: true, fresh: true };
    const data = [
      { ...event, id: 1, type: 'near_support' },
      { ...event, id: 2, type: 'support_break', distancePct: 1 },
      { ...event, id: 3, type: 'trend_flip' },
      { ...event, id: 4, type: 'support_touch', priceFresh: false },
    ];
    expect(() => consumeScannerEvents(db, { data, nextAfter: 5 }, now)).toThrow();
    expect(types()).toEqual([]);
    consumeScannerEvents(db, { data, nextAfter: 4 }, now);
    consumeScannerEvents(db, { data: [], nextAfter: 4 }, now);
    expect(readAlertState(db, 'scanner:cursor')).toBe(4);
    expect(types()).toEqual(['near_support', 'support_break', 'trend_flip']);
  });

  it('retries persisted deliveries on restart, isolates amounts and disables expired devices', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'fintrack-alert-test-'));
    const file = join(folder, 'alerts.db');
    let persistent = new Database(file);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      runMigrations(persistent);
      persistent.prepare('INSERT INTO lp_push_devices VALUES (?,?,?,?,?)').run('device', 'https://web.push.apple.com/example', '{}', 'iPhone', now);
      const event = { ...context('unique'), key: 'unique', type: 'range_up' as const, body: 'Private number 10 SOL' };
      const first = queueAlert(persistent, event, alertDefaults);
      expect(queueAlert(persistent, event, alertDefaults)).toBeUndefined();
      const transport = vi.fn()
        .mockRejectedValueOnce({ statusCode: 503, headers: { 'retry-after': '2' } })
        .mockResolvedValueOnce({ statusCode: 201 })
        .mockRejectedValueOnce({ statusCode: 410 });
      const options = { subject: 'mailto:test@example.com', publicKey: 'test', privateKey: 'test' };
      await drainPush(persistent, options, transport, () => now + 400);
      expect(transport.mock.calls[0][1]).not.toContain('10 SOL');
      expect(persistent.prepare('SELECT status FROM lp_push_outbox').pluck().get()).toBe('pending');
      persistent.close();
      persistent = new Database(file);
      await drainPush(persistent, options, transport, () => now + 2500);
      expect(persistent.prepare('SELECT status,attempts,submitted FROM lp_push_outbox WHERE event_id=?').get(first))
        .toEqual({ status: 'accepted', attempts: 2, submitted: now + 2500 });
      queueAlert(persistent, { ...event, key: 'second' }, alertDefaults);
      await drainPush(persistent, options, transport, () => now + 2600);
      expect(persistent.prepare('SELECT endpoint FROM lp_push_devices').pluck().get()).toBe('expired:device');
      expect(persistent.prepare('SELECT type FROM lp_alert_events WHERE type=?').pluck().get('delivery')).toBe('delivery');
    } finally { clock.mockRestore(); persistent.close(); rmSync(folder, { recursive: true, force: true }); }
  });
});

it('authenticates the internal route and refuses cleartext remote transport or redirects', async () => {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ apiVersion: 'v1', asOf: now / 1000, healthy: true })));
  const client = scannerClient({ SCANNER_API_TOKEN: 'test-token' }, request)!;
  expect(await client('/health')).toMatchObject({ healthy: true });
  expect(request.mock.calls[0]).toMatchObject(['http://127.0.0.1:9012/internal/technical-scanner/v1/health?', {
    headers: { Authorization: 'Bearer test-token' }, redirect: 'error',
  }]);
  expect(scannerClient({ SCANNER_API_TOKEN: 'test-token', SCANNER_API_URL: 'http://example.com/internal/technical-scanner/v1' })).toBeNull();
});

it('isolates discovery presets, validates quote history and serves cached results as stale', async () => {
  const app = Fastify();
  await app.register(cookie);
  setPasswordHash(db, 'test-session-hash');
  const headers = { cookie: 'session=' + createSession(db) };
  const asOf = now / 1000;
  const poolMeta = { address: pool, baseMint, quoteMint };
  let failed = false;
  const scanner = vi.fn(async (path: string, query?: URLSearchParams, _account?: string, body?: unknown) => {
    if (path.endsWith('/presets/fintrack-discovery')) return { config: body, asOf };
    if (path.endsWith('/results')) {
      if (failed) throw new Error('timeout');
      expect(query?.get('preset')).toBe('fintrack-discovery');
      expect(query?.get('limit')).toBe('25');
      return { asOf, data: [{ pool: poolMeta, scanner: null }], total: 1 };
    }
    if (path === '/lp-center/dlmm/watchlist') {
      expect(query?.get('applyFilters')).toBe('false');
      const offset = query?.get('offset');
      expect(offset).toBe(query?.get('limit') === '100' ? '0' : '25');
      return { asOf, data: [{ pool: poolMeta, matches: false, outsideCatalog: true, excludedBy: ['marketCapUsd'] }], total: offset === '25' ? 26 : 1 };
    }
    if (path.endsWith('/chart')) {
      const dlmm = path.startsWith('/lp-center/dlmm/');
      const timeframe = query?.get('timeframe');
      const limit = query?.get('limit');
      const accepted = limit === (dlmm ? timeframe === '15m' ? '24' : '50' : '350');
      const supertrend = dlmm ? { warmedUp: true, value: 9, direction: 'bullish', segment: 1 } : undefined;
      return { ...poolMeta, timeframe, priceUnit: 'quote_per_base',
        status: accepted ? 'ok' : 'unavailable',
        data: accepted ? [{ time: 3600, open: 10, close: 10, low: 10, high: 10, supertrend }] : [],
        ...(dlmm ? { supertrend: { source: 'on_demand_closed_candles', status: 'ok' } } : {}),
        nextBefore: accepted ? 3600 : null };
    }
    if (path.endsWith('/health')) return { asOf, atrLength: 10, atrMultiplier: 3 };
    if (path.startsWith('/lp-center/')) return { pool: poolMeta };
    throw new Error('No scanner candle history');
  });
  registerScreeningRoutes(app, db, scanner);
  const active = vi.spyOn(Date, 'now');
  try {
    const base = '/api/lp-screening/discovery/';
    const payload = { view: 'results', config: { lane: 'trending', activityWindow: '5m', sort: 'windowVolume', dedup: 'mint',
      ranges: { marketCapUsd: { max: 3_000_000 }, poolFeesSol: { min: 30 }, poolVolumeUsd_5m: { min: 2000 }, tokenVolumeUsd_5m: { min: 4000 } } } };
    expect((await app.inject({ method: 'POST', url: base + 'dlmm', payload })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: base + 'dlmm', headers, payload:
      { ...payload, config: { timeframe: '1h' } } })).statusCode).toBe(400);
    const post = (mode: string, payload: object) => app.inject({ method: 'POST', url: base + mode, headers, payload });
    const dlmm = await post('dlmm', payload);
    expect(dlmm.json()).toMatchObject({ state: 'live', value: { total: 1, data: [{ scanner: null }] } });
    const beforeWatch = scanner.mock.calls.length;
    const watch = await post('dlmm', { ...payload, view: 'watchlist', offset: 25 });
    expect(watch.json()).toMatchObject({ state: 'live', value: { total: 26, data: [{ matches: false, outsideCatalog: true }] } });
    expect(scanner.mock.calls.slice(beforeWatch).map(([route]) => route)).toEqual(['/lp-center/dlmm/watchlist']);
    const savedPool = '2EaPabotUYRjovx147aeG4ogmBBPtXo3jPs5A6zwW2yC';
    const saveWatch = db.prepare('INSERT INTO lp_alert_state VALUES (?,?)');
    saveWatch.run('watch:' + pool, JSON.stringify(now));
    saveWatch.run('watch:' + savedPool, JSON.stringify(now));
    const monitored = await post('dlmm', { ...payload, view: 'watchlist' });
    expect(monitored.json()).toMatchObject({ state: 'live', value: { total: 2, data: [
      { pool: { address: pool }, outsideCatalog: true },
      { pool: { address: savedPool }, pendingWatch: true, metrics: {} },
    ] } });
    expect((await post('limit-order', payload)).statusCode).toBe(400);
    await post('limit-order', { view: 'results', config: { timeframe: '4h' } });
    const writes = scanner.mock.calls.filter(([route]) => route.includes('/presets/'));
    expect(writes.map(([route, , account, config]) => [route, account, config])).toEqual([
      ['/lp-center/dlmm/presets/fintrack-discovery', 'fintrack-owner', { ...payload.config, dedup: 'pool' }],
      ['/lp-center/limit-order/presets/fintrack-discovery', 'fintrack-owner', { timeframe: '4h' }],
    ]);
    for (const [mode, query] of [['dlmm', ''], ['dlmm', '?timeframe=15m&before=7200'], ['limit-order', '?before=7200']]) {
      const chart = await app.inject({ url: base + mode + '/' + pool + '/summary' + query, headers });
      expect(chart.json()).toMatchObject({ state: 'live', value: {
        candles: { status: 'ok', data: [{ time: 3600 }], nextBefore: 3600 }, scanner: {},
      } });
      if (mode === 'dlmm') expect(chart.json().value).toMatchObject({
        candles: { data: [{ supertrend: { warmedUp: true, value: 9 } }] },
        indicator: { source: 'on_demand_closed_candles' },
      });
    }
    expect(scanner.mock.calls.find(([route, query]) =>
      route.endsWith('/chart') && query?.get('timeframe') === '15m')?.[1]?.get('before')).toBe('7200');
    expect(scanner.mock.calls.find(([route]) =>
      route.includes('/limit-order/') && route.endsWith('/chart'))?.[1]?.get('before')).toBe('7200');
    active.mockReturnValue(Date.now() + 4000);
    failed = true;
    expect((await post('dlmm', payload)).json()).toMatchObject({ state: 'stale', value: { total: 1 } });
  } finally {
    active.mockRestore();
    await app.close();
  }
});

it('plots only confirmed matching segments and leaves gaps and flips open', () => {
  const candles = [300, 600, 900, 1500, 1800].map(time => ({ time, open: 6, high: 8, low: 4, close: 7, volumeUsd: 10 }));
  const trend = [
    { time: 300, direction: 'bullish', support: 4, warmedUp: true, segment: 1 },
    { time: 600, direction: 'bullish', support: 5, warmedUp: true, segment: 1 },
    { time: 900, direction: 'bearish', resistance: 8, warmedUp: true, segment: 2 },
    { time: 1500, direction: 'bearish', resistance: 9, warmedUp: true, segment: 2 },
    { time: 1800, direction: 'bearish', resistance: 12, warmedUp: false, segment: 2 },
  ];
  const runs = trendRuns(chartRows(candles, null, trend, '5m'), '5m');
  expect(runs.map(run => [run.side, run.data.map(point => point.time)])).toEqual([
    ['bullish', [300, 600]], ['bearish', [900]], ['bearish', [1500]],
  ]);
});

it('compresses tiny prices on the axis and renders rounded zero as neutral', () => {
  expect(scalePrice(.000003956545613)).toBe('3,957e-6');
  expect(scalePrice(1017.6829)).toBe('1.017,68');
  expect(signed(-0.001)).toBe('0%');
  expect(signed(18646.81)).toBe('+18.646,81%');
});

it('emits one grace-qualified source incident and one recovery across database reopen', () => {
  const folder = mkdtempSync(join(tmpdir(), 'fintrack-source-test-'));
  const file = join(folder, 'db.sqlite');
  db.close();
  try {
    db = new Database(file);
    runMigrations(db);
    sourceHealth(db, 'Pro', 'timeout', now);
    sourceHealth(db, 'Pro', 'ok', now + 10_000);
    sourceHealth(db, 'Pro', 'timeout', now + 20_000);
    sourceHealth(db, 'Pro', 'auth_error', now + 30_000);
    expect(types()).toEqual([]);
    db.close();
    db = new Database(file);
    sourceHealth(db, 'Pro', 'timeout', now + 320_000);
    sourceHealth(db, 'Pro', 'timeout', now + 360_000);
    sourceHealth(db, 'Pro', 'ok', now + 370_000);
    sourceHealth(db, 'Pro', 'ok', now + 380_000);
    expect(types()).toEqual(['stale', 'recovered']);
  } finally {
    db.close();
    db = new Database(':memory:');
    rmSync(folder, { recursive: true, force: true });
  }
});

it('compares ROI against 3% and retains a legacy USD threshold', () => {
  const row = (pnl: number, at: number) => ({ updatedAt: at / 1000, pnlUsd: pnl,
    allTimeDeposits: { total: { usd: 1000 } }, allTimeWithdrawals: { total: { usd: 0 } },
    allTimeFees: { total: { usd: 0 } }, unrealizedPnl: {
      balances: 1000 + pnl, unclaimedFeeTokenX: { usd: 0 }, unclaimedFeeTokenY: { usd: 0 },
      unclaimedRewardTokenX: { usd: 0 }, unclaimedRewardTokenY: { usd: 0 },
    } });
  pnlSignals(db, context('pct'), alertSettings(db), row(3, now), false);
  expect(types()).toEqual([]);
  pnlSignals(db, context('pct', 1000), alertSettings(db), row(30, now + 1000), false);
  expect(types()).toEqual(['take_profit']);
  db.prepare('INSERT INTO lp_alert_rules VALUES (?,?)').run('global', JSON.stringify({ unit: 'usd', takeProfit: 3 }));
  pnlSignals(db, context('legacy'), alertSettings(db), row(3, now), false);
  expect(types()).toEqual(['take_profit', 'take_profit']);
});
