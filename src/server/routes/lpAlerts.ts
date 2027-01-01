import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { alertLabels, alertUnits, amountRules, type AlertType } from '../../shared/lpAlerts.js';
import { scannerAddress } from '../../shared/screening.js';
import { alertSettings, queueAlert, readAlertState, vapidDetails } from '../services/lpAlertStore.js';
import { getPasswordHash, isSessionValid } from './auth.js';

const type = z.enum(Object.keys(alertLabels) as [AlertType, ...AlertType[]]);
const scope = z.string().refine(value => value === 'global' ||
  /^(wallet|position|pool|order):/.test(value) && scannerAddress.test(value.split(':')[1]) && value.split(':').length === 2);
const amount = z.number().positive().max(1e12).nullable().optional();
const rules = z.object({
  enabled: z.boolean().optional(), private: z.boolean().optional(), types: z.record(type, z.boolean()).optional(),
  rangePct: z.number().min(0).max(25).optional(), orderPct: z.number().min(0).max(25).optional(),
  supportPct: z.number().min(0).max(25).optional(), hysteresis: z.number().min(0).max(10).optional(),
  cooldown: z.number().int().min(0).max(86400).optional(), unit: z.enum(['usd', 'sol', 'pct']).optional(),
  units: z.record(z.enum(amountRules), z.enum(alertUnits)).optional(),
  healthGrace: z.number().int().min(0).max(86400).optional(), healthFailures: z.number().int().min(1).max(30).optional(),
  takeProfit: amount, stopLoss: amount, trailing: amount, fee: amount,
}).strict();
const uuid = z.string().uuid();
const endpoint = z.string().max(2048).url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
    (['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com', 'web.push.apple.com'].includes(url.hostname)
      || url.hostname.endsWith('.notify.windows.com') || url.hostname.endsWith('.push.apple.com'));
});
const subscription = z.object({
  endpoint, name: z.string().trim().min(1).max(60),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{87}$/), auth: z.string().regex(/^[\w-]{22}$/) }),
});

export function registerLpAlertRoutes(app: FastifyInstance, db: Database.Database) {
  void app.register(async router => {
    router.addHook('onRequest', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!getPasswordHash(db) || !isSessionValid(db, req.cookies.session)) return reply.code(401).send({ error: 'Belum masuk' });
      if (req.method !== 'GET' && req.headers['sec-fetch-site'] === 'cross-site') return reply.code(403).send({ error: 'Asal permintaan tidak sah.' });
    });
    router.get('/', async req => {
      const filter = z.object({ unread: z.coerce.number().int().min(0).max(1).default(0),
        type: type.optional(), before: z.coerce.number().int().positive().optional(),
      }).parse(req.query);
      return {
        publicKey: vapidDetails()?.publicKey ?? null,
        heartbeat: readAlertState(db, 'heartbeat') ?? null,
        sources: (db.prepare("SELECT substr(key,8,length(key)-14) AS name, value FROM lp_alert_state WHERE key LIKE 'health:%:status'").all() as Array<{ name: string; value: string }>).map(row => ({ name: row.name, ...JSON.parse(row.value) })),
        unread: (db.prepare('SELECT count(*) AS n FROM lp_alert_events WHERE read_at IS NULL').get() as { n: number }).n,
        devices: db.prepare("SELECT id,name,created_at FROM lp_push_devices WHERE endpoint LIKE 'https://%' ORDER BY created_at DESC").all(),
        watches: db.prepare("SELECT substr(key,7) AS address, value FROM lp_alert_state WHERE key LIKE 'watch:%'").all(),
        events: db.prepare(`SELECT e.*, (SELECT json_group_object(status,n) FROM (
            SELECT status,count(*) AS n FROM lp_push_outbox WHERE event_id=e.id GROUP BY status
          )) AS delivery FROM lp_alert_events e
          WHERE (?=0 OR e.read_at IS NULL) AND (? IS NULL OR e.type=?) AND (? IS NULL OR e.id<?)
          ORDER BY e.id DESC LIMIT 25`).all(filter.unread, filter.type ?? null, filter.type ?? null, filter.before ?? null, filter.before ?? null),
      };
    });
    router.get('/rules', async req => {
      const key = scope.parse((req.query as { scope?: unknown })?.scope ?? 'global');
      const row = db.prepare('SELECT settings FROM lp_alert_rules WHERE scope=?').get(key) as { settings: string } | undefined;
      return { effective: alertSettings(db, ...(key === 'global' ? [] : [key])), overrides: row ? JSON.parse(row.settings) : {} };
    });
    router.put('/rules', async req => {
      const { scope: key, settings } = z.object({ scope, settings: rules }).parse(req.body);
      db.prepare('INSERT INTO lp_alert_rules VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET settings=excluded.settings')
        .run(key, JSON.stringify(settings));
      return { ok: true };
    });
    router.put('/watch', async req => {
      const { address, watch } = z.object({ address: z.string().regex(scannerAddress), watch: z.boolean() }).parse(req.body);
      const now = Date.now();
      if (watch) db.prepare('INSERT INTO lp_alert_state VALUES (?,?) ON CONFLICT(key) DO NOTHING').run('watch:' + address, JSON.stringify(now));
      else db.prepare('DELETE FROM lp_alert_state WHERE key=?').run('watch:' + address);
      return { ok: true };
    });
    router.post('/devices', async (req, reply) => {
      const { endpoint, name, keys } = subscription.parse(req.body);
      if (!vapidDetails()) return reply.code(503).send({ error: 'Web Push belum dikonfigurasi.' });
      const row = db.prepare(`INSERT INTO lp_push_devices VALUES (?,?,?,?,?) ON CONFLICT(endpoint)
        DO UPDATE SET keys=excluded.keys,name=excluded.name RETURNING id`).get(randomUUID(), endpoint, JSON.stringify(keys), name, Date.now());
      return row;
    });
    router.delete('/devices/:id', async req => {
      const id = uuid.parse((req.params as { id: string }).id);
      db.transaction(() => {
        db.prepare("UPDATE lp_push_devices SET endpoint='revoked:' || id, keys='{}' WHERE id=?").run(id);
        db.prepare("UPDATE lp_push_outbox SET status='revoked',finished=? WHERE device_id=? AND status='pending'").run(Date.now(), id);
      }).immediate();
      return { ok: true };
    });
    router.post('/test', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
      const { id, delay } = z.object({ id: uuid, delay: z.union([z.literal(0), z.literal(15)]).default(0) }).parse(req.body);
      if (!vapidDetails() || !db.prepare("SELECT 1 FROM lp_push_devices WHERE id=? AND endpoint LIKE 'https://%'").get(id)) {
        return reply.code(409).send({ error: 'Aktifkan push pada perangkat ini.' });
      }
      const now = Date.now();
      return { id: queueAlert(db, { key: `test:${randomUUID()}`, type: 'test', body: 'Push uji diminta.', occurred: now, observed: now },
        alertSettings(db), id, delay * 1000) };
    });
    router.patch('/read', async req => {
      const id = z.number().int().positive().nullable().parse((req.body as { id?: number } | null)?.id);
      db.prepare('UPDATE lp_alert_events SET read_at=? WHERE read_at IS NULL AND (? IS NULL OR id=?)').run(Date.now(), id, id);
      return { ok: true };
    });
  }, { prefix: '/api/lp-alerts' });
}
