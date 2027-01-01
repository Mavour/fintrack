import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lpRecord } from '../../shared/lpCenter.js';
import { scannerAddress, scannerFrames } from '../../shared/screening.js';
import { scannerClient } from '../providers/screening.js';
import { getPasswordHash, isSessionValid } from './auth.js';
import type Database from 'better-sqlite3';

const timeframe = z.enum(scannerFrames).default('1h');
const listQuery = z.object({
  timeframe, mode: z.enum(['dlmm', 'limit-order']), filter: z.enum(['near', 'support', 'new', 'all']),
  sort: z.enum(['distance', 'marketCap', 'tvl', 'volume', 'pool', 'support', 'liquidity']),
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
    } catch {
      return { state: prior ? 'stale' : 'unavailable', value: prior?.value ?? null };
    }
  }
  app.get('/api/lp-screening', { preHandler: auth }, async req => {
    const q = listQuery.parse(req.query);
    return read(JSON.stringify(q), async () => {
      const local = q.sort === 'pool' || q.sort === 'support' || q.sort === 'liquidity';
      const params = new URLSearchParams({ ...q, sort: local ? 'volume' : q.sort, nearPct: String(q.nearPct),
        offset: String(local ? 0 : q.offset), limit: local ? '100' : '25' });
      const results = await scanner!('/results', params);
      if (!Array.isArray(results.data)) throw new Error('Missing scanner results');
      if (local) {
        const rows = [...results.data];
        while (rows.length < Number(results.total) && rows.length <= 10000) {
          params.set('offset', String(rows.length));
          const page = await scanner!('/results', params);
          if (!Array.isArray(page.data) || !page.data.length) break;
          rows.push(...page.data);
        }
        rows.sort((a, b) => {
          if (q.sort === 'pool') return String(a.pool?.name ?? a.pool?.address).localeCompare(String(b.pool?.name ?? b.pool?.address));
          if (q.sort === 'liquidity') return Number(b.pool?.activeLiquidityUsd ?? -Infinity) - Number(a.pool?.activeLiquidityUsd ?? -Infinity);
          return String(a.pool?.quoteMint).localeCompare(String(b.pool?.quoteMint)) ||
            Number(b.scanner?.support ?? -Infinity) - Number(a.scanner?.support ?? -Infinity);
        });
        results.data = rows.slice(q.offset, q.offset + 25);
        results.offset = q.offset;
        results.limit = 25;
      }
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
      const query = new URLSearchParams({ timeframe: q.timeframe, limit: '160' });
      if (q.before) query.set('before', String(q.before));
      const [detail, candles, indicator] = await Promise.all([
        scanner!(pool, query), scanner!(pool + '/candles', query), scanner!(pool + '/supertrend', query),
      ]);
      const meta = lpRecord(detail.pool);
      if (meta.address !== address || [candles, indicator].some(series => series.address !== address ||
          series.baseMint !== meta.baseMint || series.quoteMint !== meta.quoteMint || series.timeframe !== q.timeframe)) {
        throw new Error('Mismatched chart identity');
      }
      let priceUsd: number | null = null;
      if (typeof meta.quoteMint === 'string' && scannerAddress.test(meta.quoteMint) && process.env.JUPITER_API_KEY) {
        try {
          const prices = await fetch('https://api.jup.ag/price/v3?ids=' + meta.quoteMint, {
            headers: { 'x-api-key': process.env.JUPITER_API_KEY }, redirect: 'error', signal: AbortSignal.timeout(1200),
          });
          if (prices.ok) {
            const quote = lpRecord(lpRecord(await prices.json())[meta.quoteMint]).usdPrice;
            const price = lpRecord(detail.scanner).price;
            if (typeof quote === 'number' && quote > 0 && typeof price === 'number' && Number.isFinite(quote * price) && price > 0) priceUsd = quote * price;
          }
        } catch { /* Optional Jupiter quote. */ }
      }
      return { ...detail, candles, indicator, priceUsd };
    });
  });
}
