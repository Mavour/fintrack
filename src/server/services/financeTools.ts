import type Database from 'better-sqlite3';
import { z } from 'zod';
import { getAccount } from './accountService.js';
import { recordFinanceChange } from './financeHistory.js';
import { createTransaction } from './transactionService.js';
import { toWitaInput } from '../../shared/time.js';

const positiveId = z.number().int().positive().safe();
const category = z.string().trim().min(1, 'Isi kategori.').max(60);
export const financeMonth = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/, 'Pilih bulan yang valid.');
const financeDate = z.string().refine((value) => {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Pilih tanggal yang valid.');

export const reconciliationInput = z.object({
  account_id: positiveId,
  expected_balance_idr: z.number().int().nonnegative().safe(),
  actual_balance_idr: z.number().int().nonnegative().safe(),
  reason: z.string().trim().min(1, 'Isi alasan koreksi saldo.').max(250),
});

export function reconcileAccount(db: Database.Database, input: z.infer<typeof reconciliationInput>) {
  return db.transaction(() => {
    const account = getAccount(db, input.account_id);
    if (!account?.is_active) throw Object.assign(new Error('Pilih akun yang aktif.'), { statusCode: 400 });
    if (account.balance_idr !== input.expected_balance_idr) {
      throw Object.assign(new Error('Saldo FinTrack sudah berubah. Muat ulang sebelum mencatat koreksi.'), { statusCode: 409 });
    }
    if (account.balance_idr === input.actual_balance_idr) return account;
    db.prepare("UPDATE accounts SET balance_idr = ?, updated_at = datetime('now') WHERE id = ?")
      .run(input.actual_balance_idr, account.id);
    const updated = getAccount(db, account.id)!;
    recordFinanceChange(db, 'reconcile', null, { accounts: [account] }, { accounts: [updated], reason: input.reason });
    return updated;
  }).immediate();
}

export const budgetInput = z.object({
  month: financeMonth, category, amount_idr: z.number().int().nonnegative().safe(),
});

export function setBudget(db: Database.Database, input: z.infer<typeof budgetInput>): void {
  if (input.amount_idr === 0) {
    db.prepare('DELETE FROM monthly_budgets WHERE month = ? AND category = ?').run(input.month, input.category);
    return;
  }
  db.prepare(`INSERT INTO monthly_budgets (month, category, amount_idr) VALUES (?, ?, ?)
    ON CONFLICT(month, category) DO UPDATE SET amount_idr = excluded.amount_idr`)
    .run(input.month, input.category, input.amount_idr);
}

export function listBudgets(db: Database.Database, month: string) {
  return db.prepare(`WITH spending AS (
    SELECT trim(category) AS category, SUM(amount_idr) AS spent_idr FROM transactions
    WHERE kind = 'expense' AND id NOT IN (SELECT transaction_id FROM investment_withdrawals) AND strftime('%Y-%m', occurred_at, '+8 hours') = ?
    GROUP BY trim(category) COLLATE NOCASE
  )
  SELECT b.category, b.amount_idr, COALESCE(s.spent_idr, 0) AS spent_idr
  FROM monthly_budgets b LEFT JOIN spending s ON b.category = s.category
  WHERE b.month = ? ORDER BY b.category`).all(month, month);
}

export const recurringInput = z.object({
  name: z.string().trim().min(1, 'Isi nama jadwal.').max(100),
  kind: z.enum(['expense', 'income']),
  account_id: positiveId,
  amount_idr: positiveId,
  category,
  start_date: financeDate,
});

interface RecurringRow {
  id: number; name: string; kind: 'expense' | 'income'; account_id: number;
  amount_idr: number; category: string; day_of_month: number; next_date: string;
}

export function saveRecurring(db: Database.Database, input: z.infer<typeof recurringInput>): void {
  if (!getAccount(db, input.account_id)?.is_active) {
    throw Object.assign(new Error('Pilih akun yang aktif.'), { statusCode: 400 });
  }
  db.prepare(`INSERT INTO recurring_transactions (name, kind, account_id, amount_idr, category, day_of_month, next_date)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(input.name, input.kind, input.account_id, input.amount_idr, input.category, Number(input.start_date.slice(-2)), input.start_date);
}

export function listRecurring(db: Database.Database): RecurringRow[] {
  return db.prepare('SELECT * FROM recurring_transactions ORDER BY next_date, id').all() as RecurringRow[];
}

export const occurrenceInput = z.object({
  expected_date: financeDate,
  occurred_on: financeDate,
  amount_idr: positiveId,
});

export function postOccurrence(db: Database.Database, id: number, input: z.infer<typeof occurrenceInput>) {
  return db.transaction(() => {
    const draft = db.prepare('SELECT * FROM recurring_transactions WHERE id = ?').get(id) as RecurringRow | undefined;
    if (!draft) throw Object.assign(new Error('Jadwal sudah tidak tersedia.'), { statusCode: 404 });
    if (draft.next_date !== input.expected_date) {
      throw Object.assign(new Error('Jadwal sudah berubah. Muat ulang untuk melihat draf terbaru.'), { statusCode: 409 });
    }
    const today = toWitaInput(new Date().toISOString()).slice(0, 10);
    if (draft.next_date > today || input.occurred_on > today) {
      throw Object.assign(new Error('Transaksi berulang bisa dicatat mulai tanggal jatuh tempo.'), { statusCode: 400 });
    }
    const month = new Date(`${draft.next_date.slice(0, 7)}-01T00:00:00Z`);
    month.setUTCMonth(month.getUTCMonth() + 1);
    const end = new Date(month);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    const day = Math.min(draft.day_of_month, end.getUTCDate());
    const nextDate = `${month.toISOString().slice(0, 7)}-${String(day).padStart(2, '0')}`;
    const tx = createTransaction(db, {
      kind: draft.kind, account_id: draft.account_id, amount_idr: input.amount_idr,
      category: draft.category, note: draft.name, occurred_at: `${input.occurred_on}T00:00:00+08:00`,
    });
    db.prepare('UPDATE recurring_transactions SET next_date = ? WHERE id = ?').run(nextDate, id);
    return tx;
  }).immediate();
}
