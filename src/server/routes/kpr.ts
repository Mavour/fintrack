import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { loanSchema, schedule } from '../../shared/kpr.js';

export function registerKprRoutes(app: FastifyInstance, db: Database.Database) {
  app.get('/api/kpr', async (_, reply) => {
    const row = db.prepare('SELECT revision, profile_json FROM kpr_profile WHERE id=1').get() as
      { revision: number; profile_json: string } | undefined;
    return reply
      .header('Cache-Control', 'private, no-store')
      .send({ revision: row?.revision ?? 0, loan: row ? JSON.parse(row.profile_json) : null });
  });
  app.put('/api/kpr', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const parsed = z
      .object({ revision: z.number().int().nonnegative(), loan: loanSchema })
      .safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'Periksa isian profil, tanggal dan nominal KPR.' });
    const { loan, revision } = parsed.data;
    try {
      schedule(loan);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    const json = JSON.stringify(loan);
    const saved =
      revision === 0
        ? db.prepare('INSERT OR IGNORE INTO kpr_profile VALUES (1,1,?)').run(json)
        : db
            .prepare('UPDATE kpr_profile SET revision=revision+1, profile_json=? WHERE id=1 AND revision=?')
            .run(json, revision);
    if (!saved.changes)
      return reply.code(409).send({ error: 'Profil berubah di sesi lain. Muat ulang halaman.' });
    return { revision: revision + 1 };
  });
}
