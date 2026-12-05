import type { FastifyInstance, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { saveFinanceRequest } from '../services/financeRequest.js';
import {
  upsertAsset,
  deleteAsset,
  UpsertAssetSchema,
  AssetTypeSchema,
  getUnifiedPortfolio,
  listWithdrawalAssets,
  setCostBasis,
  deleteCostBasis,
} from '../services/portfolioService.js';
import { createInvestmentWithdrawal, InvestmentWithdrawalSchema } from '../services/transactionService.js';

export function registerPortfolioRoutes(app: FastifyInstance, db: Database.Database): void {
  // Aset manual tetap tersedia saat harga belum ada. Duplikat wallet
  // dikecualikan, dan token wallet tersembunyi dihitung di hidden_tokens.
  app.get('/api/portfolio', async (req) => {
    const q = z.object({ type: AssetTypeSchema.optional(), show_all: z.coerce.boolean().optional() }).parse((req as { query: unknown }).query);
    const u = getUnifiedPortfolio(db, q.type);
    return {
      assets: u.assets,
      wallet_tokens: u.wallet_tokens,
      hidden_tokens: u.hidden_tokens,
      wallet_defi: u.wallet_defi,
      total_value_idr: u.total_value_idr,
      total_cost_idr: u.total_cost_idr,
      floating_pl_idr: u.floating_pl_idr,
      by_type: u.by_type,
      cost_basis: u.cost_basis,
      diversification_score: u.diversification_score,
      diversification_label: u.diversification_label,
      lp_value_idr: u.lp_value_idr,
      lp_fees_idr: u.lp_fees_idr,
    };
  });

  app.put('/api/portfolio', async (req, reply) => {
    const parsed = UpsertAssetSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0].message });
    }
    return reply.code(201).send(upsertAsset(db, parsed.data));
  });

  app.post('/api/portfolio/withdrawals', async (req, reply) => {
    try {
      const input = InvestmentWithdrawalSchema.parse(req.body);
      return reply.code(201).send(saveFinanceRequest(db, req.headers['idempotency-key'], 'withdrawal', input, () => createInvestmentWithdrawal(db, input)));
    } catch (e: unknown) {
      const err = e as { statusCode?: number; message?: string };
      return reply.code(err.statusCode ?? 400).send({ error: err.message ?? 'Pencairan gagal disimpan' });
    }
  });

  app.get('/api/portfolio/withdrawal-assets', async () => listWithdrawalAssets(db));

  app.delete('/api/portfolio/:symbol', async (req: FastifyRequest<{ Params: { symbol: string } }>, reply) => {
    try {
      deleteAsset(db, req.params.symbol.toUpperCase());
      return { ok: true };
    } catch (e: unknown) {
      const err = e as { statusCode?: number; message?: string };
      return reply.code(err.statusCode ?? 400).send({ error: err.message ?? 'Asset not found' });
    }
  });

  // Harga beli token wallet (diisi user; penggerak satu-satunya P/L wallet).
  app.put('/api/cost-basis', async (req, reply) => {
    try {
      const body = z.object({ symbol: z.string().min(1).max(40), buy_price_idr: z.number().int().min(0) }).parse(req.body);
      return reply.code(201).send(setCostBasis(db, body.symbol, body.buy_price_idr));
    } catch (e: unknown) {
      const err = e as { message?: string };
      return reply.code(400).send({ error: err.message ?? 'Invalid cost basis' });
    }
  });

  app.delete('/api/cost-basis/:symbol', async (req: FastifyRequest<{ Params: { symbol: string } }>, reply) => {
    try {
      deleteCostBasis(db, req.params.symbol);
      return { ok: true };
    } catch (e: unknown) {
      return reply.code(404).send({ error: 'Cost basis not found' });
    }
  });
}
