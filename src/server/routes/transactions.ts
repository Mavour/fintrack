import type { FastifyInstance, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { saveFinanceRequest } from '../services/financeRequest.js';
import {
  listTransactions,
  listDestinationBanks,
  FeeSuggestionSchema,
  suggestAdminFee,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  CreateTxSchema,
  UpdateTxSchema,
  TxKindSchema,
  CreateCategorySchema,
  listTransactionCategories,
  listRecentTransactionNotes,
  createTransactionCategory,
} from '../services/transactionService.js';

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  kind: TxKindSchema.optional(),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

const IdParam = z.object({ id: z.coerce.number().int().positive() });

export function registerTransactionRoutes(app: FastifyInstance, db: Database.Database): void {
  app.get('/api/transactions/destination-banks', async () => listDestinationBanks(db));

  app.get('/api/transactions/fee-suggestion', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { fee_idr: suggestAdminFee(db, FeeSuggestionSchema.parse(req.query)) };
  });

  app.get('/api/transactions/categories', async () => listTransactionCategories(db));

  app.get('/api/transactions/notes', async (req) => {
    const { kind } = z.object({ kind: z.enum(['expense', 'income', 'external_transfer']) }).parse(req.query);
    return listRecentTransactionNotes(db, kind);
  });

  app.post('/api/transactions/categories', async (req, reply) => {
    try {
      return reply.code(201).send(createTransactionCategory(db, CreateCategorySchema.parse(req.body)));
    } catch (e: unknown) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.get('/api/transactions', async (req) => {
    const q = ListQuery.parse((req as { query: unknown }).query);
    return listTransactions(db, q);
  });

  app.post('/api/transactions', async (req, reply) => {
    try {
      const input = CreateTxSchema.parse(req.body);
      return reply.code(201).send(saveFinanceRequest(db, req.headers['idempotency-key'], 'transaction', input, () => createTransaction(db, input)));
    } catch (e: unknown) {
      const err = e as { statusCode?: number; message?: string };
      return reply.code(err.statusCode ?? 400).send({ error: err.message ?? 'Invalid transaction' });
    }
  });

  app.patch('/api/transactions/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    try {
      const params = IdParam.parse(req.params);
      return updateTransaction(db, params.id, UpdateTxSchema.parse(req.body));
    } catch (e: unknown) {
      const err = e as { statusCode?: number; message?: string };
      return reply.code(err.statusCode ?? 400).send({ error: err.message ?? 'Update failed' });
    }
  });

  app.delete('/api/transactions/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    try {
      const params = IdParam.parse(req.params);
      deleteTransaction(db, params.id);
      return { ok: true };
    } catch (e: unknown) {
      const err = e as { statusCode?: number; message?: string };
      return reply.code(err.statusCode ?? 400).send({ error: err.message ?? 'Delete failed' });
    }
  });
}
