import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { listFinanceChanges } from '../services/financeHistory.js';
import { saveFinanceRequest } from '../services/financeRequest.js';
import {
  budgetInput, financeMonth, listBudgets, listRecurring, occurrenceInput, postOccurrence,
  reconcileAccount, reconciliationInput, recurringInput, saveRecurring, setBudget,
} from '../services/financeTools.js';

const id = z.coerce.number().int().positive().safe();
const params = z.object({ id });

export function registerFinanceRoutes(app: FastifyInstance, db: Database.Database): void {
  app.get('/api/finance/history', (req) => {
    const query = z.object({ before: id.optional() }).parse(req.query);
    return listFinanceChanges(db, query.before);
  });
  app.post('/api/finance/reconcile', (req) => {
    const input = reconciliationInput.parse(req.body);
    return saveFinanceRequest(db, req.headers['idempotency-key'], 'reconcile', input, () => reconcileAccount(db, input));
  });
  app.get('/api/finance/budgets', (req) => {
    const { month } = z.object({ month: financeMonth }).parse(req.query);
    return listBudgets(db, month);
  });
  app.put('/api/finance/budgets', (req) => {
    setBudget(db, budgetInput.parse(req.body));
    return { ok: true };
  });
  app.get('/api/finance/recurring', () => listRecurring(db));
  app.post('/api/finance/recurring', (req, reply) => {
    const input = recurringInput.parse(req.body);
    return reply.code(201).send(saveFinanceRequest(db, req.headers['idempotency-key'], 'recurring', input, () => {
      saveRecurring(db, input);
      return { ok: true };
    }));
  });
  app.delete('/api/finance/recurring/:id', (req) => {
    db.prepare('DELETE FROM recurring_transactions WHERE id = ?').run(params.parse(req.params).id);
    return { ok: true };
  });
  app.post('/api/finance/recurring/:id/post', (req, reply) => {
    const draftId = params.parse(req.params).id;
    const input = occurrenceInput.parse(req.body);
    return reply.code(201).send(saveFinanceRequest(db, req.headers['idempotency-key'], `occurrence:${draftId}`, input, () =>
      postOccurrence(db, draftId, input)));
  });
}
