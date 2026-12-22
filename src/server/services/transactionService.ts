import type Database from 'better-sqlite3';
import { z } from 'zod';
import { getAccount } from './accountService.js';
import { parseQty } from './money.js';
import { getAssetBySymbol, upsertAsset, listWithdrawalAssets, restoreWithdrawnAsset, withdrawAssetUnits, type WithdrawnAsset } from './portfolioService.js';
import { normalizeTransactionTimestamp } from '../../shared/time.js';
import { cashTransferKind, cashTransferKinds, cashTransfers, externalTransferCategory, supportsAdminFee, normalizeDestinationBank, commonDestinationBanks } from '../../shared/cashTransfer.js';
import { recordFinanceChange, snapshotBalances } from './financeHistory.js';

export const TxKindSchema = z.enum(['expense', 'income', 'transfer']);
export type TxKind = z.infer<typeof TxKindSchema>;

export const CreateCategorySchema = z.object({
  kind: z.enum(['expense', 'income']),
  name: z.string().trim().min(1, 'Nama kategori wajib diisi').max(60, 'Nama kategori maksimal 60 karakter'),
});

export function listTransactionCategories(db: Database.Database): Record<'expense' | 'income', string[]> {
  const rows = db.prepare(`
    SELECT kind, name FROM transaction_categories
    UNION
    SELECT kind, trim(category) AS name FROM transactions
    WHERE kind IN ('expense', 'income') AND length(trim(category)) BETWEEN 1 AND 60
      AND id NOT IN (SELECT transaction_id FROM investment_withdrawals)
    ORDER BY name COLLATE NOCASE
  `).all() as Array<{ kind: 'expense' | 'income'; name: string }>;
  const result: Record<'expense' | 'income', string[]> = { expense: [], income: [] };
  for (const row of rows) result[row.kind].push(row.name);
  return result;
}

export function listRecentTransactionNotes(db: Database.Database, kind: 'expense' | 'income' | 'external_transfer'): string[] {
  return db.prepare(`
    SELECT trim(note) FROM transactions WHERE kind = ?
      AND (category = ?) = ?
      AND id NOT IN (SELECT expense_id FROM transaction_admin_fees)
      AND length(trim(note)) BETWEEN 1 AND 500
      AND id NOT IN (SELECT transaction_id FROM investment_withdrawals)
    GROUP BY trim(note) COLLATE NOCASE
    ORDER BY MAX(id) DESC LIMIT 80
  `).pluck().all(kind === 'external_transfer' ? 'expense' : kind, externalTransferCategory, Number(kind === 'external_transfer')) as string[];
}

function requireTransferRecipient(kind: TxKind, category: string, note: string): string {
  if (kind !== 'expense' || category !== externalTransferCategory) return note;
  if (!note.trim()) throw Object.assign(new Error('Isi nama penerima transfer'), { statusCode: 400 });
  return note.trim();
}

export function createTransactionCategory(db: Database.Database, input: z.infer<typeof CreateCategorySchema>): { kind: 'expense' | 'income'; name: string } {
  const parsed = CreateCategorySchema.parse(input);
  db.prepare('INSERT INTO transaction_categories (kind, name) VALUES (?, ?) ON CONFLICT DO NOTHING')
    .run(parsed.kind, parsed.name);
  return db.prepare('SELECT kind, name FROM transaction_categories WHERE kind = ? AND name = ?')
    .get(parsed.kind, parsed.name) as { kind: 'expense' | 'income'; name: string };
}

const OccurredAtSchema = z.string().transform((value, ctx) => {
  const timestamp = normalizeTransactionTimestamp(value);
  if (timestamp !== null) return timestamp;
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Tanggal transaksi tidak valid' });
  return z.NEVER;
});

const routeText = z.string().trim().max(80).transform(value => value.replace(/\s+/g, ' '));
const bankText = routeText.transform(normalizeDestinationBank);

export function listDestinationBanks(db: Database.Database): string[] {
  const names = db.prepare("SELECT DISTINCT destination_bank FROM transaction_fee_routes WHERE destination_bank <> '' ORDER BY destination_bank COLLATE NOCASE").pluck().all() as string[];
  const banks = new Map<string, string>();
  for (const name of [...commonDestinationBanks, ...names.map(normalizeDestinationBank)]) {
    if (!banks.has(name.toLowerCase())) banks.set(name.toLowerCase(), name);
  }
  return [...banks.values()];
}

export const FeeSuggestionSchema = z.object({
  kind: z.enum(['transfer', 'external_transfer', ...cashTransferKinds]),
  account_id: z.coerce.number().int().positive(),
  to_account_id: z.coerce.number().int().positive().optional(),
  destination_bank: bankText.optional(), transfer_method: routeText,
});

export function suggestAdminFee(db: Database.Database, route: z.infer<typeof FeeSuggestionSchema>): number | null {
  const external = route.kind === 'external_transfer';
  if (!route.transfer_method || (external ? !route.destination_bank : !route.to_account_id)) return null;
  const cashKind = cashTransferKind(route.kind);
  const category = external ? externalTransferCategory : cashKind ? cashTransfers[cashKind].category : null;
  const bank = external ? route.destination_bank! : '';
  const alias = commonDestinationBanks.some(name => name === bank) ? 'Bank ' + bank : bank;
  const result = db.prepare(`SELECT COALESCE(fee.amount_idr, 0)
    FROM transaction_fee_routes r JOIN transactions t ON r.transaction_id = t.id
    LEFT JOIN transaction_admin_fees link ON link.parent_id = t.id
    LEFT JOIN transactions fee ON fee.id = link.expense_id
    WHERE t.kind = ? AND t.account_id = ? AND t.to_account_id IS ?
      AND (? IS NULL OR t.category = ?) AND r.destination_bank COLLATE NOCASE IN (?, ?) AND r.method = ? COLLATE NOCASE
      AND (? IS NOT NULL OR t.category NOT IN (${cashTransferKinds.map(() => '?').join(',')}))
    ORDER BY t.occurred_at DESC, t.id DESC LIMIT 1`).pluck().get(
    external ? 'expense' : 'transfer', route.account_id, external ? null : route.to_account_id,
    category, category, bank, alias, route.transfer_method, category,
    ...cashTransferKinds.map(key => cashTransfers[key].category),
  ) as number | undefined;
  return result ?? null;
}

const AdminFeeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional();

export const CreateTxSchema = z.object({
  kind: z.enum(['expense', 'income', 'transfer', 'external_transfer', ...cashTransferKinds]),
  fee_idr: AdminFeeSchema,
  destination_bank: bankText.optional(),
  transfer_method: routeText.optional(),
  amount_idr: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  account_id: z.number().int().positive(),
  to_account_id: z.number().int().positive().nullable().optional(),
  category: z.string().min(1).max(60).default('Lainnya'),
  note: z.string().max(500).default(''),
  occurred_at: OccurredAtSchema.optional(),
});
export type CreateTxInput = z.infer<typeof CreateTxSchema>;

const InvestmentPaymentSchema = CreateTxSchema.pick({
  amount_idr: true, account_id: true, note: true, occurred_at: true,
}).extend({
  symbol: z.string().trim().min(1).max(40).transform((symbol) => symbol.toUpperCase()),
});
export const PurchaseSchema = InvestmentPaymentSchema.extend({
  type: z.enum(['crypto', 'reksadana']),
  name: z.string().trim().max(120).default(''),
  qty: z.string().regex(/^\d+(?:\.\d+)?$/).max(40).refine(v => parseQty(v).gt(0), 'Jumlah unit harus positif'),
});

function refreshAverageCost(db: Database.Database, symbol: string): void {
  const asset = getAssetBySymbol(db, symbol)!;
  const qty = parseQty(asset.qty);
  const average = qty.isZero() ? 0 : parseQty(String(asset.total_cost_idr)).div(qty).round().toNumber();
  if (!Number.isSafeInteger(average)) throw Object.assign(new Error('Harga rata-rata per unit terlalu besar'), { statusCode: 400 });
  db.prepare('UPDATE assets SET avg_buy_price_idr = ? WHERE id = ?').run(average, asset.id);
}

export function purchaseInvestment(db: Database.Database, payment: z.infer<typeof PurchaseSchema>): Tx {
  return db.transaction(() => {
    requireActiveBank(db, payment.account_id);
    const before = snapshotBalances(db, payment.account_id);
    const tx = createTransaction(db, { ...payment, kind: 'expense', category: 'Investasi' }, false);
    const asset = getAssetBySymbol(db, payment.symbol) ?? upsertAsset(db, {
      type: payment.type, symbol: payment.symbol, name: payment.name, qty: '0', avg_buy_price_idr: 0,
    });
    if (asset.type !== payment.type || asset.superseded_by_wallet) throw Object.assign(new Error('Pilih aset manual dengan tipe yang sesuai'), { statusCode: 400 });
    restoreWithdrawnAsset(db, { asset_id: asset.id, qty: payment.qty, cost_idr: payment.amount_idr });
    refreshAverageCost(db, asset.symbol);
    const price = parseQty(String(payment.amount_idr)).div(payment.qty).toNumber();
    if (!Number.isFinite(price)) throw new Error('Harga per unit terlalu besar');
    db.prepare("INSERT OR IGNORE INTO price_cache (symbol, price_idr, source, fetched_at) VALUES (?, ?, 'manual', datetime('now'))").run(asset.symbol, price);
    db.prepare('INSERT INTO investment_withdrawals (transaction_id, symbol, asset_id, qty, cost_idr) VALUES (?, ?, ?, ?, ?)')
      .run(tx.id, asset.symbol, asset.id, payment.qty, payment.amount_idr);
    const result = getTransaction(db, tx.id)!;
    recordFinanceChange(db, 'create', tx.id, { accounts: before }, { tx: result, accounts: snapshotBalances(db, payment.account_id) });
    return result;
  }).immediate();
}

export const InvestmentWithdrawalSchema = z.discriminatedUnion('source', [
  InvestmentPaymentSchema.extend({
    source: z.literal('manual'),
    qty: z.string().trim().min(1).max(40).refine((qty) => {
      try { return parseQty(qty).gt(0); }
      catch { return false; }
    }, 'Masukkan jumlah unit yang lebih dari 0'),
  }),
  InvestmentPaymentSchema.extend({ source: z.literal('wallet'), asset_key: z.string().min(1).max(160).optional() }),
]);

export const UpdateTxSchema = z.object({
  fee_idr: AdminFeeSchema,
  destination_bank: bankText.optional(),
  transfer_method: routeText.optional(),
  category: z.string().min(1).max(60).optional(),
  note: z.string().max(500).optional(),
  occurred_at: OccurredAtSchema.optional(),
  amount_idr: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  account_id: z.number().int().positive().optional(),
  to_account_id: z.number().int().positive().nullable().optional(),
});
export type UpdateTxInput = z.infer<typeof UpdateTxSchema>;

export interface Tx {
  id: number;
  kind: TxKind;
  amount_idr: number;
  account_id: number | null;
  to_account_id: number | null;
  category: string;
  note: string;
  occurred_at: string;
  created_at: string;
  fee_idr: number;
  fee_parent_id: number | null;
  destination_bank: string | null;
  transfer_method: string | null;
  investment_symbol: string | null;
  investment_asset_key: string | null;
}

const selectTransactions = `SELECT transactions.*, investment_withdrawals.symbol AS investment_symbol,
  investment_withdrawals.wallet_asset_key AS investment_asset_key,
  COALESCE((SELECT amount_idr FROM transactions fee WHERE fee.id = admin_fee.expense_id), 0) AS fee_idr,
  fee_link.parent_id AS fee_parent_id, fee_route.destination_bank, fee_route.method AS transfer_method
  FROM transactions LEFT JOIN investment_withdrawals ON investment_withdrawals.transaction_id = transactions.id
  LEFT JOIN transaction_admin_fees admin_fee ON admin_fee.parent_id = transactions.id
  LEFT JOIN transaction_admin_fees fee_link ON fee_link.expense_id = transactions.id
  LEFT JOIN transaction_fee_routes fee_route ON fee_route.transaction_id = transactions.id`;

function getBalance(db: Database.Database, id: number): number {
  const row = db.prepare('SELECT balance_idr FROM accounts WHERE id = ?').get(id) as
    | { balance_idr: number }
    | undefined;
  if (!row) throw Object.assign(new Error(`Account ${id} not found`), { statusCode: 404 });
  return row.balance_idr;
}

function validateBalance(balance: number): void {
  if (balance < 0) throw Object.assign(new Error('Insufficient balance'), { statusCode: 400 });
  if (!Number.isSafeInteger(balance))
    throw Object.assign(new Error('Balance exceeds safe integer limit'), { statusCode: 400 });
}

type TxEffect = Pick<Tx, 'kind' | 'amount_idr' | 'account_id' | 'to_account_id'> & { fee_idr?: number };

/** Validate the net adjustment so an edit only needs funds to cover the difference. */
function adjustBalances(
  db: Database.Database,
  before?: TxEffect,
  after?: TxEffect,
): void {
  const deltas = new Map<number, bigint>();
  const add = (id: number, amount: bigint) => deltas.set(id, (deltas.get(id) ?? 0n) + amount);
  const collect = (tx: TxEffect, sign: bigint) => {
    const amount = BigInt(tx.amount_idr) * sign;
    add(tx.account_id!, tx.kind === 'income' ? amount : -amount);
    if (tx.fee_idr) add(tx.account_id!, -BigInt(tx.fee_idr) * sign);
    if (tx.kind === 'transfer') add(tx.to_account_id!, amount);
  };
  if (before) collect(before, -1n);
  if (after) collect(after, 1n);
  const update = db.prepare(`UPDATE accounts SET balance_idr = ?, updated_at = datetime('now') WHERE id = ?`);
  for (const [id, delta] of deltas) {
    if (delta === 0n) continue;
    const next = Number(BigInt(getBalance(db, id)) + delta);
    validateBalance(next);
    update.run(next, id);
  }
}

function validateShape(input: Pick<Tx, 'kind' | 'account_id'> & { to_account_id?: number | null }): void {
  if (input.kind === 'transfer') {
    if (!input.to_account_id) throw Object.assign(new Error('to_account_id required'), { statusCode: 400 });
    if (input.to_account_id === input.account_id)
      throw Object.assign(new Error('Cannot transfer to same account'), { statusCode: 400 });
  } else if (input.to_account_id) {
    throw Object.assign(new Error('to_account_id only for transfer'), { statusCode: 400 });
  }
}

export function requireActiveBank(db: Database.Database, id: number): void {
  const account = getAccount(db, id);
  if (account?.type !== 'bank' || !account.is_active) {
    throw Object.assign(new Error('Pilih rekening bank yang aktif'), { statusCode: 400 });
  }
}

function requireActiveTxAccount(db: Database.Database, id: number): void {
  const account = getAccount(db, id);
  if (!account) throw Object.assign(new Error(`Account ${id} not found`), { statusCode: 404 });
  if (!account.is_active) throw Object.assign(new Error('Pilih akun yang aktif.'), { statusCode: 400 });
}

function requireCashTransferAccount(db: Database.Database, id: number, type: (typeof cashTransfers)[keyof typeof cashTransfers]['from' | 'to'], kind: keyof typeof cashTransfers): void {
  const account = getAccount(db, id);
  if (account?.type !== type || !account.is_active) {
    const labels = { bank: 'bank', cash: 'tunai', e_wallet: 'e-wallet' };
    const { category, from, to } = cashTransfers[kind];
    const message = `${category} harus dari akun ${labels[from]} aktif ke akun ${labels[to]} aktif`;
    throw Object.assign(new Error(message), { statusCode: 400 });
  }
}

function validateAdminFee(kind: TxKind, category: string, fee: number): void {
  if (fee && !supportsAdminFee(kind, category))
    throw Object.assign(new Error('Biaya admin hanya tersedia untuk transfer'), { statusCode: 400 });
}

function requireParentTransaction(tx: Tx): void {
  if (tx.fee_parent_id !== null)
    throw Object.assign(new Error('Ubah atau hapus biaya admin melalui transaksi asalnya'), { statusCode: 400 });
}

/** Balance adjustments are applied together with the parent transaction. */
function saveAdminFee(db: Database.Database, id: number, tx: {
  fee_idr?: number; account_id: number | null; occurred_at: string; category: string;
}): void {
  const existing = db.prepare('SELECT expense_id FROM transaction_admin_fees WHERE parent_id = ?').pluck().get(id);
  const note = `Biaya admin · ${tx.category}`;
  if (existing && !tx.fee_idr) {
    db.prepare('DELETE FROM transaction_admin_fees WHERE parent_id = ?').run(id);
    db.prepare('DELETE FROM transactions WHERE id = ?').run(existing);
  } else if (existing) {
    db.prepare('UPDATE transactions SET amount_idr = ?, account_id = ?, occurred_at = ?, note = ? WHERE id = ?')
      .run(tx.fee_idr, tx.account_id, tx.occurred_at, note, existing);
  } else if (tx.fee_idr) {
    const expense = db.prepare("INSERT INTO transactions (kind, amount_idr, account_id, category, note, occurred_at) VALUES ('expense', ?, ?, 'Biaya Admin', ?, ?)")
      .run(tx.fee_idr, tx.account_id, note, tx.occurred_at);
    db.prepare('INSERT INTO transaction_admin_fees (parent_id, expense_id) VALUES (?, ?)').run(id, expense.lastInsertRowid);
  }
}

function saveFeeRoute(db: Database.Database, id: number, tx: {
  kind: TxKind; category: string; destination_bank?: string | null; transfer_method?: string | null;
}): void {
  if (!supportsAdminFee(tx.kind, tx.category)) return;
  if (!tx.transfer_method && !tx.destination_bank) {
    db.prepare('DELETE FROM transaction_fee_routes WHERE transaction_id = ?').run(id);
    return;
  }
  db.prepare(`INSERT INTO transaction_fee_routes (transaction_id, destination_bank, method)
    VALUES (?, ?, ?) ON CONFLICT(transaction_id) DO UPDATE SET destination_bank = excluded.destination_bank, method = excluded.method`)
    .run(id, tx.kind === 'expense' ? tx.destination_bank ?? '' : '', tx.transfer_method ?? '');
}

export function createTransaction(db: Database.Database, input: CreateTxInput, audit = true): Tx {
  const request = CreateTxSchema.parse(input);
  const cashKind = cashTransferKind(request.kind, request.category);
  const kind: TxKind = request.kind === 'income' ? 'income'
    : request.kind === 'transfer' || cashKind ? 'transfer' : 'expense';
  const category = cashKind ? cashTransfers[cashKind].category
    : request.kind === 'external_transfer' ? externalTransferCategory : request.category;
  const parsed = { ...request, kind, category, note: requireTransferRecipient(kind, category, request.note) };
  validateShape(parsed);
  validateAdminFee(kind, category, parsed.fee_idr ?? 0);
  const occurred = parsed.occurred_at ?? new Date().toISOString();
  const insert = () =>
    db
      .prepare(
        `INSERT INTO transactions (kind, amount_idr, account_id, to_account_id, category, note, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.kind,
        parsed.amount_idr,
        parsed.account_id,
        parsed.kind === 'transfer' ? (parsed.to_account_id as number) : null,
        parsed.category,
        parsed.note,
        occurred,
      );
  const atomic = db.transaction(() => {
    if (cashKind) {
      requireCashTransferAccount(db, parsed.account_id, cashTransfers[cashKind].from, cashKind);
      requireCashTransferAccount(db, parsed.to_account_id!, cashTransfers[cashKind].to, cashKind);
    } else {
      if (kind === 'expense' && category === externalTransferCategory) requireActiveBank(db, parsed.account_id);
      else requireActiveTxAccount(db, parsed.account_id);
      if (parsed.kind === 'transfer') requireActiveTxAccount(db, parsed.to_account_id!);
    }
    const ids = [parsed.account_id, parsed.to_account_id];
    const before = audit ? snapshotBalances(db, ...ids) : [];
    adjustBalances(db, undefined, { ...parsed, to_account_id: parsed.to_account_id ?? null });
    const id = Number(insert().lastInsertRowid);
    if (parsed.fee_idr) saveAdminFee(db, id, { ...parsed, occurred_at: occurred });
    if (parsed.transfer_method || parsed.destination_bank) saveFeeRoute(db, id, parsed);
    const tx = getTransaction(db, id)!;
    if (audit) recordFinanceChange(db, 'create', tx.id, { accounts: before }, { tx, accounts: snapshotBalances(db, ...ids) });
    return tx;
  });
  return atomic.immediate();
}

export function createInvestmentWithdrawal(db: Database.Database, input: z.infer<typeof InvestmentWithdrawalSchema>): Tx {
  const payment = InvestmentWithdrawalSchema.parse(input);
  const { symbol } = payment;
  return db.transaction(() => {
    requireActiveBank(db, payment.account_id);
    let walletKey: string | null = null;
    if (payment.source === 'wallet') {
      const matches = listWithdrawalAssets(db).filter((asset) => asset.source === 'wallet' && asset.symbol === symbol &&
        (payment.asset_key === undefined || asset.key === payment.asset_key));
      if (matches.length !== 1) {
        throw Object.assign(new Error('Pilih aset wallet yang tersedia dan spesifik'), { statusCode: 400 });
      }
      walletKey = matches[0].key;
    }
    // Manual holdings supply units. Wallet holdings are updated by the wallet sync.
    const withdrawn = payment.source === 'manual' ? withdrawAssetUnits(db, symbol, payment.qty) : null;
    const before = snapshotBalances(db, payment.account_id);
    const tx = createTransaction(db, { ...payment, kind: 'income', category: 'Pencairan Investasi' }, false);
    db.prepare('INSERT INTO investment_withdrawals (transaction_id, symbol, asset_id, qty, cost_idr, wallet_asset_key) VALUES (?, ?, ?, ?, ?, ?)')
      .run(tx.id, symbol, withdrawn?.asset_id ?? null, withdrawn?.qty ?? null, withdrawn?.cost_idr ?? null, walletKey);
    const result = { ...tx, investment_symbol: symbol, investment_asset_key: walletKey };
    recordFinanceChange(db, 'create', tx.id, { accounts: before }, { tx: result, accounts: snapshotBalances(db, payment.account_id) });
    return result;
  }).immediate();
}

export function getTransaction(db: Database.Database, id: number): Tx | undefined {
  return db.prepare(`${selectTransactions} WHERE transactions.id = ?`).get(id) as Tx | undefined;
}

export function listTransactions(
  db: Database.Database,
  opts: { limit?: number; offset?: number; kind?: TxKind; month?: string } = {},
): Tx[] {
  const { limit = 50, offset = 0, kind, month } = opts;
  const where: string[] = [];
  const params: unknown[] = [];
  if (kind) {
    where.push(kind !== 'transfer' ? 'kind = ? AND investment_withdrawals.transaction_id IS NULL' : 'kind = ?');
    params.push(kind);
  }
  if (month) {
    // month format YYYY-MM
    where.push(`strftime('%Y-%m', occurred_at, '+8 hours') = ?`);
    params.push(month);
  }
  const sql = `${selectTransactions} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...params, limit, offset) as Tx[];
}

export function updateTransaction(db: Database.Database, id: number, input: UpdateTxInput): Tx {
  const parsed = UpdateTxSchema.parse(input);
  const atomic = db.transaction(() => {
    const existing = getTransaction(db, id);
    if (!existing) throw Object.assign(new Error('Transaction not found'), { statusCode: 404 });
    requireParentTransaction(existing);
    const previousCashKind = cashTransferKind(existing.kind, existing.category);
    const next = {
      ...existing,
      amount_idr: parsed.amount_idr ?? existing.amount_idr,
      fee_idr: parsed.fee_idr ?? existing.fee_idr,
      destination_bank: parsed.destination_bank ?? existing.destination_bank,
      transfer_method: parsed.transfer_method ?? existing.transfer_method,
      account_id: parsed.account_id ?? existing.account_id,
      to_account_id: parsed.to_account_id === undefined ? existing.to_account_id : parsed.to_account_id,
      category: previousCashKind || existing.investment_symbol || (existing.kind === 'expense' && existing.category === externalTransferCategory) ? existing.category : parsed.category ?? existing.category,
      note: parsed.note ?? existing.note,
      occurred_at: parsed.occurred_at ?? existing.occurred_at,
    };
    if (existing.investment_symbol && existing.kind === 'expense' && existing.amount_idr !== next.amount_idr)
      throw Object.assign(new Error('Hapus dan catat ulang untuk mengubah nominal investasi'), { statusCode: 400 });
    validateAdminFee(next.kind, next.category, next.fee_idr);
    next.note = requireTransferRecipient(next.kind, next.category, next.note);
    validateShape(next);
    const cashKind = cashTransferKind(next.kind, next.category);
    const external = next.kind === 'expense' && next.category === externalTransferCategory;
    if (next.account_id !== existing.account_id || cashKind !== previousCashKind || (external && next.category !== existing.category)) {
      if (cashKind) requireCashTransferAccount(db, next.account_id!, cashTransfers[cashKind].from, cashKind);
      else if (existing.investment_symbol || external) requireActiveBank(db, next.account_id!);
      else requireActiveTxAccount(db, next.account_id!);
    }
    if (next.kind === 'transfer' && (next.to_account_id !== existing.to_account_id || cashKind !== previousCashKind)) {
      if (cashKind) requireCashTransferAccount(db, next.to_account_id!, cashTransfers[cashKind].to, cashKind);
      else requireActiveTxAccount(db, next.to_account_id!);
    }
    const ids = [existing.account_id, existing.to_account_id, next.account_id, next.to_account_id];
    const before = { tx: existing, accounts: snapshotBalances(db, ...ids) };
    adjustBalances(db, existing, next);
    db.prepare(
      `UPDATE transactions SET amount_idr = ?, account_id = ?, to_account_id = ?, category = ?, note = ?, occurred_at = ? WHERE id = ?`,
    ).run(
      next.amount_idr, next.account_id, next.to_account_id,
      next.category,
      next.note, next.occurred_at,
      id,
    );
    if (next.fee_idr || existing.fee_idr) saveAdminFee(db, id, next);
    if (parsed.transfer_method !== undefined || parsed.destination_bank !== undefined) saveFeeRoute(db, id, next);
    const updated = getTransaction(db, id)!;
    recordFinanceChange(db, 'update', id, before, { tx: updated, accounts: snapshotBalances(db, ...ids) });
    return updated;
  });
  return atomic.immediate();
}

export function deleteTransaction(db: Database.Database, id: number): void {
  const atomic = db.transaction(() => {
    const existing = getTransaction(db, id);
    if (!existing) throw Object.assign(new Error('Transaction not found'), { statusCode: 404 });
    requireParentTransaction(existing);
    const ids = [existing.account_id, existing.to_account_id];
    const before = { tx: existing, accounts: snapshotBalances(db, ...ids) };
    adjustBalances(db, existing);
    if (existing.investment_symbol) {
      const withdrawn = db.prepare('SELECT asset_id, qty, cost_idr FROM investment_withdrawals WHERE transaction_id = ? AND asset_id IS NOT NULL')
        .get(id) as WithdrawnAsset | undefined;
      if (withdrawn && existing.kind === 'expense') {
        const asset = getAssetBySymbol(db, existing.investment_symbol)!;
        if ((asset.total_cost_idr ?? 0) < existing.amount_idr)
          throw Object.assign(new Error('Modal tersisa tidak cukup untuk membatalkan pembelian'), { statusCode: 409 });
        withdrawAssetUnits(db, asset.symbol, withdrawn.qty);
        db.prepare('UPDATE assets SET total_cost_idr = ? WHERE id = ?').run(asset.total_cost_idr! - existing.amount_idr, asset.id);
        refreshAverageCost(db, asset.symbol);
      } else if (withdrawn) restoreWithdrawnAsset(db, withdrawn);
    }
    if (existing.fee_idr) saveAdminFee(db, id, { ...existing, fee_idr: 0 });
    if (existing.transfer_method !== null || existing.destination_bank !== null)
      db.prepare('DELETE FROM transaction_fee_routes WHERE transaction_id = ?').run(id);
    db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
    recordFinanceChange(db, 'delete', id, before, { accounts: snapshotBalances(db, ...ids) });
  });
  atomic.immediate();
}
