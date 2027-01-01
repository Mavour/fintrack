import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { lpPeriods, lpProtocols, lpRecord, lpSum, lpResources, lpTimezone, type LpRead } from '../../shared/lpCenter.js';
import { isSolanaAddress } from '../services/address.js';
import { listWallets } from '../services/walletRegistry.js';
import { fetchDlmmPositionDetails } from '../providers/meteoraDlmm.js';
import { readAlertState } from '../services/lpAlertStore.js';
import { fresh, sourceOutcome } from '../services/lpAlertSignals.js';
import { lpClosedStats } from '../services/lpCenterClosed.js';

const address = z.string().min(32).max(44).refine(isSolanaAddress, 'Alamat Solana tidak valid.');
const querySchema = z.object({
  wallet: address,
  pool: address.optional(),
  protocol: z.enum(lpProtocols).default('dlmm'),
  resource: z.enum(lpResources),
  period: z.enum(lpPeriods).default('30d'),
  status: z.enum(['open', 'closed']).default('open'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
});

export function lpCenterSource(q: z.infer<typeof querySchema>, pageSize = 10) {
  const paging = `page=${q.page}&page_size=${pageSize}`;
  const period = `time_range=${q.period}`;
  const timezone = `timezone=${encodeURIComponent(lpTimezone)}`;
  const portfolio = 'https://portfolio.datapi.meteora.ag';
  const product = `https://${q.protocol}.datapi.meteora.ag`;
  const pool = q.pool ? `/${q.pool}` : '';
  switch (q.resource) {
    case 'balances': return `${portfolio}/balances/${q.wallet}`;
    case 'performance': return `${portfolio}/performances/${q.wallet}?${period}`;
    case 'chart': return `${portfolio}/chart/cumulative/${q.wallet}?${period}&${timezone}&resolution=${q.period === 'all' ? 'monthly' : 'daily'}`;
    case 'calendar': return `${portfolio}/chart/calendar/${q.wallet}?month=${q.month}&${timezone}`;
    case 'orders': return `${product}/wallets/${q.wallet}/limit_orders/${q.status}/pools${pool}?${paging}`;
    case 'pool': return `${product}/pools${pool}`;
    case 'positions':
      if (q.protocol === 'dlmm-pro') return `${product}/wallets/${q.wallet}/positions/pools${pool}?status=${q.status}&${paging}`;
      if (pool) return `${product}/positions${pool}/pnl?user=${q.wallet}&status=${q.status}&${paging}`;
      return `${product}/portfolio${q.status === 'open' ? '/open' : ''}?user=${q.wallet}&${paging}${q.status === 'closed' ? '&days_back=365' : ''}`;
    case 'range': return `rpc:${q.wallet}`;
    case 'closed-stats': return `closed:${q.wallet}:${q.period}`;
  }
}

export function registerLpCenterRoutes(app: FastifyInstance, db: Database.Database): void {
  const cache = new Map<string, LpRead<unknown>>();
  const attempts = new Map<string, Promise<LpRead<unknown>>>();
  const nextRead = new Map<string, number>();

  app.get('/api/lp-center/wallets', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const fx = db.prepare("SELECT rate, fetched_at FROM fx_cache WHERE pair = 'USDIDR'").get() as { rate: number; fetched_at: string } | undefined;
    const fetchedAt = fx ? Date.parse(fx.fetched_at.replace(' ', 'T') + (fx.fetched_at.endsWith('Z') ? '' : 'Z')) : NaN;
    return {
      wallets: listWallets(db).filter((wallet) => wallet.network_type === 'solana' && isSolanaAddress(wallet.address))
        .map(({ label, address }) => ({ label, address })),
      fx: fx && fx.rate > 0 && Number.isFinite(fetchedAt) ? { rate: fx.rate, at: new Date(fetchedAt).toISOString() } : null,
    };
  });

  app.get('/api/lp-center', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = querySchema.parse(req.query);
    if (q.resource === 'calendar' && !q.month) return reply.code(400).send({ error: 'Pilih bulan kalender.' });
    if (q.resource === 'pool' && !q.pool) return reply.code(400).send({ error: 'Pilih pool Meteora.' });
    const key = lpCenterSource(q);
    const previous = cache.get(key);
    const now = Date.now();
    if ((nextRead.get(key) ?? 0) > now && previous) return previous;
    const inFlight = attempts.get(key);
    if (inFlight) return inFlight;
    if (attempts.size >= 30) return { state: previous?.value ? 'stale' : 'unavailable', at: previous?.at ?? null, value: previous?.value ?? null };
    const request = (async (): Promise<LpRead<unknown>> => {
      let frame: LpRead<unknown>;
      try {
        let value: unknown;
        if (q.resource === 'range') {
          value = await fetchDlmmPositionDetails(q.wallet, true);
        } else if (q.resource === 'closed-stats') {
          const signal = AbortSignal.timeout(15_000);
          const get = async (url: string) => {
            const response = await fetch(url, { signal });
            if (!response.ok) throw new Error('Meteora tidak tersedia');
            return lpRecord(await response.json());
          };
          const performanceKey = lpCenterSource({ ...q, resource: 'performance' });
          const pending = attempts.get(performanceKey);
          const performance = lpRecord((pending ? await pending : cache.get(performanceKey))?.value ?? await get(performanceKey));
          if (performance.closed_count == null) throw new Error('Cakupan riwayat tidak tersedia');
          const days = { '1d': 1, '7d': 7, '30d': 30, '1y': 365, all: 0 }[q.period];
          const cutoff = days ? now / 1000 - days * 86400 : 0;
          value = await lpClosedStats((resource, protocol, page, pool, status = 'closed') =>
            get(lpCenterSource({ ...q, resource, protocol, page, pool, status }, protocol === 'dlmm' && resource === 'positions' && !pool ? 50 : 100)), cutoff, performance);
        } else {
          const response = await fetch(key, { signal: AbortSignal.timeout(8_000) });
          if (!response.ok) throw Object.assign(new Error(`Meteora HTTP ${response.status}`), { status: response.status });
          value = await response.json();
          const record = lpRecord(value);
          const rows = q.resource === 'chart' || q.resource === 'calendar' ? 'data_points'
            : q.resource === 'orders' || (q.resource === 'positions' && q.protocol === 'dlmm-pro') ? 'data'
              : q.resource === 'positions' ? (q.pool ? 'positions' : 'pools') : null;
          if (rows ? !Array.isArray(record[rows]) : Object.keys(record).length === 0) throw new Error('Data Meteora tidak lengkap');
          if (q.resource === 'balances') {
            const spot = db.prepare(`SELECT CASE WHEN count(value_usd)=count(*) AND min(datetime(p.synced_at)) >= datetime('now','-15 minutes') THEN sum(value_usd) END AS usd
              FROM wallet_positions p JOIN wallets w ON w.id=p.wallet_id
              WHERE w.address=? AND w.network_type='solana' AND p.kind='token'
                AND p.chain_id='solana'`).get(q.wallet) as { usd: number | null };
            const pending = lpProtocols.map(protocol => readAlertState<{ at: number; usd: number | null; sol: number | null }>(
              db, 'withdrawal:' + protocol + ':' + q.wallet));
            const valueOf = (unit: 'usd' | 'sol') => lpSum(pending.map(snapshot =>
              snapshot && fresh(now, snapshot.at, 180_000) ? snapshot[unit] : null));
            value = { ...record, wallet_available_usd: spot.usd,
              pending_withdrawal_usd: valueOf('usd'), pending_withdrawal_sol: valueOf('sol') };
          }
        }
        frame = { state: 'ready', at: new Date().toISOString(), value };
      } catch (error) {
        frame = { reason: sourceOutcome(error), state: previous?.value ? 'stale' : 'unavailable', at: previous?.at ?? null, value: previous?.value ?? null };
      }
      cache.delete(key);
      cache.set(key, frame);
      const refreshAfter = q.resource === 'closed-stats' || q.resource === 'pool' ? 300_000 : 60_000;
      nextRead.set(key, Date.now() + (frame.state === 'ready' ? refreshAfter : 20_000));
      if (cache.size > 500) {
        const oldest = cache.keys().next().value!;
        cache.delete(oldest);
        nextRead.delete(oldest);
      }
      return frame;
    })().finally(() => { attempts.delete(key); });
    attempts.set(key, request);
    return request;
  });
}
