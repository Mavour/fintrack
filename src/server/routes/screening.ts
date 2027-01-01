import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lpRecord } from '../../shared/lpCenter.js';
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
      const nearTotal = q.filter === 'near' ? results.total : await scanner!('/results', params).then(x => x.total, () => null);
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
