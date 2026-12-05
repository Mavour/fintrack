import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/server/db/database.js';
import { registerFinanceRoutes } from '../src/server/routes/finance.js';
import { registerPortfolioRoutes } from '../src/server/routes/portfolio.js';
import { registerTransactionRoutes } from '../src/server/routes/transactions.js';

describe('finance tools', () => {
  let db: Database.Database;
  let app: ReturnType<typeof Fastify>;
  const balance = () => db.prepare('SELECT balance_idr FROM accounts WHERE id = 1').pluck().get();
  const history = async () => (await app.inject('/api/finance/history')).json();
  const post = (url: string, payload: object, key?: string) => app.inject({
    method: 'POST', url, payload, headers: key ? { 'idempotency-key': key } : undefined,
  });

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    db.exec(`INSERT INTO accounts (id, name, type, balance_idr) VALUES (1, 'Bank uji', 'bank', 100000), (2, 'Tunai', 'cash', 0);
      INSERT INTO assets (symbol, type, qty) VALUES ('TEST-ASSET', 'crypto', '4');`);
    app = Fastify();
    registerFinanceRoutes(app, db);
    registerPortfolioRoutes(app, db);
    registerTransactionRoutes(app, db);
  });
  afterEach(async () => { await app.close(); db.close(); });

  it('returns the original transaction when the same request is retried and rejects a changed payload', async () => {
    const payload = { kind: 'expense', account_id: 1, amount_idr: 20000, category: 'Makan' };
    const key = 'ab'.repeat(16);
    const [first, second] = await Promise.all([post('/api/transactions', payload, key), post('/api/transactions', payload, key)]);
    expect(first.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect((await post('/api/transactions', { ...payload, amount_idr: 21000 }, key)).statusCode).toBe(409);
    expect(balance()).toBe(80000);
    expect(await history()).toMatchObject([{ action: 'create', before: { accounts: [{ balance_idr: 100000 }] }, after: { accounts: [{ balance_idr: 80000 }] } }]);

    const url = `/api/transactions/${first.json().id}`;
    expect((await app.inject({ method: 'PATCH', url, payload: { amount_idr: 25000 } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(200);
    expect(await history()).toMatchObject([
      { action: 'delete', before: { tx: { amount_idr: 25000 }, accounts: [{ balance_idr: 75000 }] }, after: { accounts: [{ balance_idr: 100000 }] } },
      { action: 'update', before: { tx: { amount_idr: 20000 } }, after: { tx: { amount_idr: 25000 } } },
      { action: 'create' },
    ]);
    expect((await post('/api/transactions', payload, key)).json()).toEqual(first.json());
    expect(balance()).toBe(100000);
  });

  it('retries investments atomically and keeps corrections out of income and expense', async () => {
    const withdrawal = { source: 'manual', symbol: 'TEST-ASSET', qty: '1.25', amount_idr: 10000, account_id: 1 };
    const key = 'cd'.repeat(16);
    const first = await post('/api/portfolio/withdrawals', withdrawal, key);
    expect(first.statusCode).toBe(201);
    expect((await post('/api/portfolio/withdrawals', withdrawal, key)).json()).toEqual(first.json());
    expect(db.prepare("SELECT qty FROM assets WHERE symbol = 'TEST-ASSET'").pluck().get()).toBe('2.75');
    const correction = { account_id: 1, expected_balance_idr: 100000, actual_balance_idr: 95000, reason: 'Mutasi rekening' };
    expect((await post('/api/finance/reconcile', correction)).statusCode).toBe(409);
    expect(balance()).toBe(110000);
    expect((await post('/api/finance/reconcile', { ...correction, expected_balance_idr: 110000 })).statusCode).toBe(200);
    expect(balance()).toBe(95000);
    expect(db.prepare('SELECT COUNT(*) FROM transactions').pluck().get()).toBe(1);
    expect(await history()).toMatchObject([
      { action: 'reconcile', before: { accounts: [{ balance_idr: 110000 }] }, after: { accounts: [{ balance_idr: 95000 }], reason: 'Mutasi rekening' } },
      { action: 'create', after: { tx: { investment_symbol: 'TEST-ASSET' } } },
    ]);
  });

  it('counts only expenses in the selected WITA month and supports changing or removing a budget', async () => {
    const expense = { kind: 'expense', account_id: 1, amount_idr: 5000, category: 'makan' };
    await post('/api/transactions', { ...expense, occurred_at: '2026-01-31T16:00:00Z' });
    await post('/api/transactions', { ...expense, occurred_at: '2026-01-31T15:59:00Z' });
    await post('/api/transactions', { ...expense, kind: 'transfer', to_account_id: 2, occurred_at: '2026-02-01' });
    const update = (amount_idr: number) => app.inject({
      method: 'PUT', url: '/api/finance/budgets', payload: { month: '2026-02', category: 'Makan', amount_idr },
    });
    const list = async () => (await app.inject('/api/finance/budgets?month=2026-02')).json();
    expect((await update(15000)).statusCode).toBe(200);
    expect(await list()).toEqual([{ category: 'Makan', amount_idr: 15000, spent_idr: 5000 }]);
    await update(25000);
    expect(await list()).toEqual([{ category: 'Makan', amount_idr: 25000, spent_idr: 5000 }]);
    await update(0);
    expect(await list()).toEqual([]);
  });

  it('clamps a monthly draft to short months, then restores its original day', async () => {
    const base = '/api/finance/recurring';
    const saved = await post(base, {
      name: 'Langganan', kind: 'expense', account_id: 1, amount_idr: 10000, category: 'Tagihan', start_date: '2024-01-31',
    });
    expect(saved.statusCode).toBe(201);
    expect(balance()).toBe(100000);
    const key = 'fe'.repeat(16);
    const first = { expected_date: '2024-01-31', occurred_on: '2024-01-31', amount_idr: 12000 };
    const created = await post(`${base}/1/post`, first, key);
    expect(created.statusCode).toBe(201);
    expect((await post(`${base}/1/post`, first, key)).json()).toEqual(created.json());
    expect((await post(`${base}/1/post`, first)).statusCode).toBe(409);
    const next = async () => (await app.inject(base)).json()[0].next_date;
    expect(await next()).toBe('2024-02-29');
    expect((await post(`${base}/1/post`, {
      expected_date: '2024-02-29', occurred_on: '2024-02-29', amount_idr: 10000,
    })).statusCode).toBe(201);
    expect(await next()).toBe('2024-03-31');
    expect(balance()).toBe(78000);
  });
});
