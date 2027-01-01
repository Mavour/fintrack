import type Database from 'better-sqlite3';
import webpush from 'web-push';
import { alertDefaults, amountRules, alertLabels, lpAlertPath, type AlertSettings, type AlertType } from '../../shared/lpAlerts.js';

export function readAlertState<T>(db: Database.Database, key: string): T | undefined {
  const row = db.prepare('SELECT value FROM lp_alert_state WHERE key=?').get(key) as { value: string } | undefined;
  return row ? JSON.parse(row.value) as T : undefined;
}

export function saveAlertState(db: Database.Database, key: string, value: unknown) {
  db.prepare('INSERT INTO lp_alert_state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
}

export function alertSettings(db: Database.Database, ...scopes: string[]): AlertSettings {
  const query = db.prepare('SELECT settings FROM lp_alert_rules WHERE scope=?');
  return ['global', ...scopes].reduce((settings, scope) => {
    const row = query.get(scope) as { settings: string } | undefined;
    if (!row) return settings;
    const change = JSON.parse(row.settings) as Partial<AlertSettings>;
    const units = { ...settings.units };
    for (const rule of amountRules) {
      if (change.units?.[rule]) units[rule] = change.units[rule];
      else if (change.unit) units[rule] = change.unit;
    }
    return { ...settings, ...(scope === 'global' && change.unit ? { takeProfit: null } : {}), ...change, units, types: { ...settings.types, ...change.types } };
  }, alertDefaults);
}

export function queueAlert(db: Database.Database, event: {
  key: string; type: AlertType; pair?: string; body: string; href?: string; occurred: number; observed: number;
}, settings: AlertSettings, device?: string, delay = 0) {
  if (event.type !== 'test' && (!settings.enabled || settings.types[event.type] === false)) return;
  return db.transaction(() => {
    const now = Date.now();
    const title = event.pair ? `${event.pair} · ${alertLabels[event.type]}` : alertLabels[event.type];
    const inserted = db.prepare(`INSERT INTO lp_alert_events(event_key,type,title,body,href,occurred,observed,queued)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(event_key) DO NOTHING`)
      .run(event.key, event.type, title, event.body, event.href ?? lpAlertPath + '?alerts=1', event.occurred, event.observed, now);
    if (!inserted.changes) return;
    if (event.type !== 'delivery') db.prepare(`INSERT INTO lp_push_outbox(event_id,device_id,scheduled,private)
      SELECT ?,id,?,? FROM lp_push_devices WHERE endpoint LIKE 'https://%' AND (? IS NULL OR id=?)`)
      .run(inserted.lastInsertRowid, now + delay, Number(settings.private), device ?? null, device ?? null);
    return Number(inserted.lastInsertRowid);
  }).immediate();
}

export function vapidDetails() {
  const { VAPID_SUBJECT: subject, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = process.env;
  if (!subject || !publicKey || !privateKey) return null;
  try { webpush.setVapidDetails(subject, publicKey, privateKey); }
  catch { return null; }
  return { subject, publicKey, privateKey };
}

export async function drainPush(db: Database.Database, vapid: NonNullable<ReturnType<typeof vapidDetails>>,
  send = webpush.sendNotification, now = Date.now) {
  type Item = { event_id: number; device_id: string; attempts: number; endpoint: string; keys: string; private: number;
    title: string; body: string; href: string; occurred: number; observed: number; queued: number };
  const rows = db.transaction(() => {
    const time = now();
    const rows = db.prepare(`SELECT o.*,d.endpoint,d.keys,e.title,e.body,e.href,e.occurred,e.observed,e.queued
      FROM lp_push_outbox o JOIN lp_push_devices d ON d.id=o.device_id JOIN lp_alert_events e ON e.id=o.event_id
      WHERE o.status='pending' AND o.scheduled<=? ORDER BY o.scheduled LIMIT 12`).all(time) as Item[];
    const claim = db.prepare('UPDATE lp_push_outbox SET scheduled=?, submitted=?, attempts=attempts+1 WHERE event_id=? AND device_id=?');
    for (const row of rows) claim.run(time + 20_000, time, row.event_id, row.device_id);
    return rows;
  }).immediate();
  await Promise.all(rows.map(async row => {
    const time = now();
    const delayed = time - row.occurred > 30_000;
    const body = row.private ? 'Buka FinTrack untuk melihat detail.' : row.body;
    const payload = JSON.stringify({ title: row.title, body: (delayed ? 'Tertunda · ' : '') + body,
      href: row.href, id: row.event_id, timestamp: row.occurred });
    let status: number | null = null;
    let retryAfter = 0;
    try {
      const result = await send({ endpoint: row.endpoint, keys: JSON.parse(row.keys) }, payload, {
        vapidDetails: vapid, TTL: 300, urgency: 'high', timeout: 4000, topic: `fintrack-${row.event_id}`,
      });
      status = result.statusCode;
    } catch (error) {
      const response = error as { statusCode?: number; headers?: Record<string, string> };
      status = response.statusCode ?? null;
      const header = response.headers?.['retry-after'] ?? '';
      retryAfter = (/^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - time) || 0;
    }
    const socketAccepted = status !== null && status >= 200 && status < 300;
    const invalid = status === 404 || status === 410;
    const retry = !socketAccepted && !invalid && (status === null || status === 429 || status >= 500) &&
      row.attempts < 7 && time - row.queued < 3_600_000;
    db.transaction(() => {
      const finished = now();
      const outcome = socketAccepted ? 'accepted' : invalid ? 'expired' : retry ? 'pending' : 'failed';
      const updated = db.prepare(`UPDATE lp_push_outbox SET status=?,http_status=?,scheduled=?,finished=?
        WHERE event_id=? AND device_id=? AND status='pending' AND attempts=?`).run(outcome, status,
        finished + Math.max(retryAfter, 1000 * 2 ** row.attempts), retry ? null : finished, row.event_id, row.device_id, row.attempts + 1);
      if (!updated.changes) return;
      if (invalid) {
        // Keep the terminal delivery receipt while rotating the invalid subscription out.
        db.prepare("UPDATE lp_push_outbox SET status='expired',finished=? WHERE device_id=? AND status='pending'").run(finished, row.device_id);
        db.prepare("UPDATE lp_push_devices SET endpoint='expired:' || id,keys='{}' WHERE id=?").run(row.device_id);
      }
      if (outcome === 'failed' || invalid) queueAlert(db, {
        key: `delivery:${row.event_id}:${row.device_id}`, type: 'delivery',
        body: invalid ? 'Aktifkan ulang push pada perangkat yang kedaluwarsa.' : 'Periksa pengaturan push dan log worker.',
        occurred: finished, observed: finished,
      }, alertSettings(db));
    }).immediate();
  }));
}
