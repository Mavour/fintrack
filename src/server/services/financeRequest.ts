import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';

const keySchema = z.string().regex(/^[a-f0-9]{32}$/, 'Kode percobaan simpan tidak valid.');

export function saveFinanceRequest<T>(
  db: Database.Database, key: unknown, action: string, payload: unknown, save: () => T,
): T {
  if (key === undefined) return save();
  const requestKey = keySchema.parse(key);
  const fingerprint = createHash('sha256').update(JSON.stringify([action, payload])).digest('hex');
  return db.transaction(() => {
    const row = db.prepare('SELECT fingerprint, response_json FROM finance_requests WHERE request_key = ?').get(requestKey) as
      { fingerprint: string; response_json: string } | undefined;
    if (row) {
      if (row.response_json === 'null') {
        throw Object.assign(new Error('Percobaan ini berasal dari data sebelum pemulihan portofolio.'), { statusCode: 409 });
      }
      if (row.fingerprint !== fingerprint) {
        throw Object.assign(new Error('Isian berbeda dari percobaan simpan sebelumnya.'), { statusCode: 409 });
      }
      return JSON.parse(row.response_json) as T;
    }
    const result = save();
    db.prepare('INSERT INTO finance_requests (request_key, fingerprint, response_json) VALUES (?, ?, ?)')
      .run(requestKey, fingerprint, JSON.stringify(result));
    return result;
  }).immediate();
}
