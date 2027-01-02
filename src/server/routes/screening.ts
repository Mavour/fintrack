import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lpRecord, lpRows } from '../../shared/lpCenter.js';
import { scannerAddress, scannerFrames, screeningBounds, screeningSorts } from '../../shared/screening.js';
import { scannerAccount, scannerClient } from '../providers/screening.js';
import { getPasswordHash, isSessionValid } from './auth.js';
import { sourceOutcome } from '../services/lpAlertSignals.js';
import { listWallets } from '../services/walletRegistry.js';
import { readAlertState, saveAlertState } from '../services/lpAlertStore.js';
import type Database from 'better-sqlite3';

const timeframe = z.enum(scannerFrames).default('1h');
const listQuery = z.object({
  timeframe, mode: z.enum(['dlmm', 'limit-order']), filter: z.enum(['near', 'support', 'new', 'all']),
  sort: z.enum(Object.keys(screeningSorts) as [keyof typeof screeningSorts, ...Array<keyof typeof screeningSorts>]),
  sortDirection: z.enum(['asc', 'desc']).optional(),
  category: z.enum(['all', 'high-volume', 'early', 'low-cap', 'watchlist', 'positions', 'orders']).optional(),
  activityWindow: z.enum(['5m', '1h', '6h', '24h']).optional(),
  quote: z.enum(['SOL', 'USDC', 'USDT']).optional(),
  ...Object.fromEntries(screeningBounds.map(key => [key, z.coerce.number().finite().min(0).max(1e15).optional()])),
  nearPct: z.coerce.number().min(0).max(25).default(5),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  security: z.enum(['any', 'authority-and-lock']).default('any'),
  product: z.enum(['all', 'dlmm', 'dlmm-pro']).default('all'),
});
const detailQuery = z.object({ timeframe, before: z.coerce.number().int().positive().optional() });
const path = z.object({ address: z.string().regex(scannerAddress), resource: z.enum(['summary', 'activity', 'holders']) });
const modeSchema = z.enum(['dlmm', 'limit-order']);
const centerScreen = z.object({
  offset: z.number().int().min(0).max(10000).default(0),
  view: z.enum(['results', 'watchlist', 'whales']),
  config: z.object({
    lane: z.enum(['all', 'high-volume', 'early', 'low-cap', 'trending']).optional(),
    activityWindow: z.enum(['5m', '1h', '6h', '24h']).optional(),
    quote: z.enum(['all', 'SOL', 'USDC', 'USDT']).optional(),
    product: z.enum(['all', 'dlmm', 'dlmm-pro']).optional(),
    sort: z.string().regex(/^\w{1,40}$/).optional(),
    direction: z.enum(['asc', 'desc']).optional(),
    launchpad: z.string().trim().min(1).max(80).optional(),
    feePeriod: z.enum(['5m', '30m', '1h', '2h', '4h', '12h', '24h', 'lifetime']).optional(),
    whale: z.enum(['all', 'favourite', 'observed', 'both']).optional(),
    minWhales: z.number().int().min(0).max(10000).optional(),
    ranges: z.record(z.string().regex(/^\w{1,40}$/), z.object({
      min: z.number().finite().min(0).max(1e15).optional(),
      max: z.number().finite().min(0).max(1e15).optional(),
    })).optional(),
    flags: z.record(z.string().regex(/^\w{1,40}$/), z.boolean()).optional(),
    timeframe: z.enum(scannerFrames).optional(),
    nearPct: z.number().finite().min(0).max(25).optional(),
    trend: z.enum(['bullish', 'bearish', 'all']).optional(),
  }),
});

export function registerScreeningRoutes(app: FastifyInstance, db: Database.Database, scanner = scannerClient()) {
  const cache = new Map<string, { value: Record<string, unknown>; stored: number }>();
  const pending = new Map<string, Promise<Record<string, unknown>>>();
  const auth = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    if (!getPasswordHash(db) || !isSessionValid(db, req.cookies.session)) return reply.code(401).send({ error: 'Belum masuk' });
  };
  async function read(key: string, load: () => Promise<Record<string, unknown>>) {
    const prior = cache.get(key);
    if (!scanner) return { state: 'unavailable', reason: 'unconfigured', value: null };
    if (prior && Date.now() - prior.stored < 3000) return { state: 'cache', value: prior.value };
    try {
      let work = pending.get(key);
      if (!work) {
        if (pending.size >= 24) throw new Error('Scanner request limit');
        work = load().finally(() => { pending.delete(key); });
        pending.set(key, work);
      }
      const value = await work;
      cache.delete(key);
      cache.set(key, { value, stored: Date.now() });
      if (cache.size > 160) cache.delete(cache.keys().next().value!);
      return { state: 'live', value };
    } catch (error) {
      return { state: prior ? 'stale' : 'unavailable', reason: sourceOutcome(error), value: prior?.value ?? null };
    }
  }
  app.put('/api/lp-screening/wallet', { preHandler: auth }, async (req, reply) => {
    const { wallet } = z.object({ wallet: z.string().regex(scannerAddress) }).parse(req.body);
    if (!listWallets(db).some(row => row.network_type === 'solana' && row.address === wallet)) {
      return reply.code(400).send({ error: 'Wallet Solana belum tersimpan.' });
    }
    if (readAlertState(db, 'scanner:wallet') !== wallet) saveAlertState(db, 'scanner:wallet', wallet);
    return { ok: true };
  });
  app.get('/api/lp-screening/coverage', { preHandler: auth }, async () => {
    return read('coverage', async () => {
      const [health, profile] = await Promise.all([
        scanner!('/health'), scanner!('/profile', undefined, scannerAccount).catch(() => null),
      ]);
      return { healthy: health.healthy, worker: health.worker, portfolio: profile?.portfolio ?? null };
    });
  });

  const center = '/lp-center';
  const preset = 'fintrack-discovery';
  const queues = new Map<string, Promise<unknown>>();
  const loadedConfig = new Map<string, string>();
  for (const resource of ['capabilities', 'health']) {
    app.get('/api/lp-screening/discovery/' + resource, { preHandler: auth }, async () =>
      read(center + '/' + resource, () => scanner!(center + '/' + resource)));
  }
  app.post('/api/lp-screening/discovery/:mode', { preHandler: auth }, async (req, reply) => {
    const mode = modeSchema.parse(lpRecord(req.params).mode);
    const body = centerScreen.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Filter screening tidak valid.' });
    const { view, offset } = body.data;
    const config = mode === 'dlmm' ? { ...body.data.config, dedup: 'pool' as const } : body.data.config;
    if (mode === 'dlmm' && (config.timeframe || config.nearPct !== undefined || config.trend || config.sort === 'distancePct')) {
      return reply.code(400).send({ error: 'Filter Supertrend khusus Limit Order.' });
    }
    if (mode === 'limit-order' && (config.activityWindow || config.lane === 'trending' || config.sort === 'windowVolume')) {
      return reply.code(400).send({ error: 'Trending per periode khusus DLMM.' });
    }
    const base = center + '/' + mode;
    const key = JSON.stringify(config);
    const localWatches = mode === 'dlmm' && view === 'watchlist' ? db.prepare(
      "SELECT substr(key, 7) FROM lp_alert_state WHERE key LIKE 'watch:%' ORDER BY value DESC, key"
    ).pluck().all().filter((address): address is string => typeof address === 'string' && scannerAddress.test(address)) : [];
    return read(JSON.stringify([base, view, offset, key, localWatches]), async () => {
      const fetchPage = async (pageOffset: number, limit: number, resource = view === 'whales' ? 'whales' : 'results') => {
        const params = new URLSearchParams({ preset, offset: String(pageOffset), limit: String(limit) });
        if (resource === 'watchlist') params.set('applyFilters', 'false');
        const page = await scanner!(base + '/' + resource, params, scannerAccount);
        if (!Array.isArray(page.data) || typeof page.total !== 'number') throw new Error('Missing LP Center results');
        return page;
      };
      // Keep the UI preset separate from the scanner profile used for alerts.
      // Serialize preset writes and reads so another tab cannot replace it mid-request.
      const work = (queues.get(mode) ?? Promise.resolve()).catch(() => undefined).then(async () => {
        if (loadedConfig.get(mode) !== key) {
          await scanner!(base + '/presets/' + preset, undefined, scannerAccount, config);
          loadedConfig.set(mode, key);
        }
        try {
          if (view === 'results') return await fetchPage(offset, 25);
          if (view === 'watchlist' && mode === 'dlmm') {
            if (!localWatches.length) return await fetchPage(offset, 25, 'watchlist');
            const first = await fetchPage(0, 100, 'watchlist');
            const rows = lpRows(first.data);
            // A locally saved address can be pending or outside the scanner profile's watch cap.
            const synced = new Set(rows.map(row => lpRecord(row.pool).address));
            if (localWatches.every(address => synced.has(address)) && offset + 25 > 100 && Number(first.total) > 100) {
              return await fetchPage(offset, 25, 'watchlist');
            }
            if (localWatches.some(address => !synced.has(address))) {
              for (let start = 100; start < Number(first.total); start += 100) {
                for (const row of lpRows((await fetchPage(start, 100, 'watchlist')).data)) {
                  const address = lpRecord(row.pool).address;
                  if (synced.has(address)) continue;
                  synced.add(address);
                  rows.push(row);
                }
              }
              rows.push(...localWatches.filter(address => !synced.has(address)).map(address => ({
                pool: { address }, scanner: null, metrics: {}, watchlisted: true, pendingWatch: true,
              })));
            }
            const total = Math.max(rows.length, Number(first.total));
            return { ...first, data: rows.slice(offset, offset + 25), offset, limit: 25, total,
              nextOffset: offset + 25 < total ? offset + 25 : null };
          }
          if (view === 'whales') {
            const [page, profile] = await Promise.all([fetchPage(offset, 25), scanner!('/profile', undefined, scannerAccount).catch(() => null)]);
            return { ...page, watchedPools: profile ? lpRows(lpRecord(profile.profile).watchlist).map(item => item.address) : null };
          }
          const first = await fetchPage(0, 100);
          const pages = [first];
          for (let start = 100; start < Number(first.total); start += 400) {
            pages.push(...await Promise.all(Array.from({ length: Math.min(4, Math.ceil((Number(first.total) - start) / 100)) },
              (_, index) => fetchPage(start + index * 100, 100))));
          }
          const unique = new Map<string, unknown>();
          for (const row of pages.flatMap(page => page.data as unknown[])) {
            const item = lpRecord(row);
            const address = lpRecord(item.pool).address;
            if (item.watchlisted === true && typeof address === 'string') unique.set(address, row);
          }
          const rows = [...unique.values()];
          return { ...first, offset, data: rows.slice(offset, offset + 25), total: rows.length,
            nextOffset: offset + 25 < rows.length ? offset + 25 : null };
        } catch (error) {
          loadedConfig.delete(mode);
          throw error;
        }
      });
      queues.set(mode, work);
      try { return await work; } finally { if (queues.get(mode) === work) queues.delete(mode); }
    });
  });

  app.get('/api/lp-screening/discovery/:mode/:address/:resource', { preHandler: auth }, async req => {
    const { mode, address, resource } = z.object({ mode: modeSchema, address: z.string().regex(scannerAddress),
      resource: z.enum(['summary', 'whales']) }).parse(req.params);
    const q = detailQuery.parse(req.query);
    const pool = center + '/' + mode + '/pools/' + address;
    return read(JSON.stringify([pool, resource, q]), async () => {
      if (resource === 'whales') return scanner!(pool + '/whales', undefined, scannerAccount);
      // Large on-demand time ranges are rejected by Meteora. A 15m bar uses three 5m bars.
      const chartLimit = mode === 'limit-order' ? '350' : q.timeframe === '15m' ? '24' : '50';
      const query = new URLSearchParams({ timeframe: q.timeframe, limit: chartLimit });
      if (q.before) query.set('before', String(q.before));
      const legacyPool = '/pools/' + address;
      const [detail, candles, legacy, health] = await Promise.all([
        scanner!(pool, undefined, scannerAccount), scanner!(pool + '/chart', query, scannerAccount),
        q.before ? null : scanner!(legacyPool, query).catch(() => null),
        scanner!(center + '/health').catch(() => null),
      ]);
      const meta = lpRecord(detail.pool);
      const samePair = (series: Record<string, unknown>) => series.address === address &&
        series.baseMint === meta.baseMint && series.quoteMint === meta.quoteMint && series.timeframe === q.timeframe &&
        series.priceUnit === 'quote_per_base';
      if (meta.address !== address || !samePair(candles) || !Array.isArray(candles.data)) throw new Error('Mismatched chart identity');
      const oldPool = lpRecord(legacy?.pool);
      const sameLegacyPool = oldPool.address === address && oldPool.baseMint === meta.baseMint && oldPool.quoteMint === meta.quoteMint;
      const trend = lpRecord(candles.scanner ?? (sameLegacyPool ? legacy?.scanner : null));
      return { ...detail, candles, indicator: {
        atrLength: health?.atrLength, multiplier: health?.atrMultiplier, ...lpRecord(candles.supertrend) },
        scanner: trend, trends: sameLegacyPool ? legacy?.trends : null,
        poolChange24hPct: sameLegacyPool ? legacy?.poolChange24hPct : null,
        priceUsd: meta.tokenIndexPriceUsd, usdSource: 'Indeks token' };
    });
  });

  app.get('/api/lp-screening', { preHandler: auth }, async req => {
    const q = listQuery.parse(req.query);
    return read(JSON.stringify(q), async () => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(q)) if (value !== undefined) params.set(key, String(value));
      params.set('limit', '25');
      const results = await scanner!('/results', params, scannerAccount);
      if (!Array.isArray(results.data)) throw new Error('Missing scanner results');
      params.set('filter', 'near');
      params.set('limit', '1');
      params.set('offset', '0');
      const nearTotal = q.filter === 'near' ? results.total : await scanner!('/results', params, scannerAccount).then(x => x.total, () => null);
      return { ...results, nearTotal };
    });
  });

  app.get('/api/lp-screening/:address/:resource', { preHandler: auth }, async req => {
    const { address, resource } = path.parse(req.params);
    const q = detailQuery.parse(req.query);
    const pool = '/pools/' + address;
    return read(JSON.stringify([address, resource, q]), async () => {
      if (resource !== 'summary') return scanner!(pool + '/' + resource);
      const query = new URLSearchParams({ timeframe: q.timeframe, limit: q.before ? '250' : '350' });
      if (q.before) query.set('before', String(q.before));
      const [detail, candles, indicator] = await Promise.all([
        scanner!(pool, query), scanner!(pool + '/candles', query), scanner!(pool + '/supertrend', query),
      ]);
      const meta = lpRecord(detail.pool);
      const samePair = (series: Record<string, unknown>) => series.address === address &&
        series.baseMint === meta.baseMint && series.quoteMint === meta.quoteMint && series.timeframe === q.timeframe;
      if (meta.address !== address || !samePair(candles) || !samePair(indicator) || !Array.isArray(candles.data)) {
        throw new Error('Mismatched chart identity');
      }
      const indexUsd = meta.tokenIndexPriceUsd;
      let priceUsd = typeof indexUsd === 'number' && Number.isFinite(indexUsd) && indexUsd > 0 ? indexUsd : null;
      let usdSource = priceUsd === null ? null : 'Indeks token';
      if (!q.before && priceUsd === null && typeof meta.quoteMint === 'string' && scannerAddress.test(meta.quoteMint) && process.env.JUPITER_API_KEY) {
        try {
          const prices = await fetch('https://api.jup.ag/price/v3?ids=' + meta.quoteMint, {
            headers: { 'x-api-key': process.env.JUPITER_API_KEY }, redirect: 'error', signal: AbortSignal.timeout(1200),
          });
          if (prices.ok) {
            const quote = lpRecord(lpRecord(await prices.json())[meta.quoteMint]).usdPrice;
            const price = lpRecord(detail.scanner).price;
            if (typeof quote === 'number' && quote > 0 && typeof price === 'number' && Number.isFinite(quote * price) && price > 0) { priceUsd = quote * price; usdSource = 'Estimasi kuotasi · Jupiter'; }
          }
        } catch { /* Optional Jupiter quote. */ }
      }
      return { ...detail, candles, indicator, priceUsd, usdSource };
    });
  });
}
