import type Database from 'better-sqlite3';

export function snapshotBalances(db: Database.Database, ...ids: Array<number | null | undefined>) {
  const select = db.prepare('SELECT id, name, balance_idr FROM accounts WHERE id = ?');
  return [...new Set(ids)].filter((id) => id != null).map((id) => select.get(id)).filter(Boolean);
}

export function recordFinanceChange(
  db: Database.Database, action: string, transactionId: number | null, before: unknown, after: unknown,
): void {
  db.prepare('INSERT INTO finance_history (action, transaction_id, before_json, after_json) VALUES (?, ?, ?, ?)')
    .run(action, transactionId, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after));
}

export function listFinanceChanges(db: Database.Database, before?: number) {
  const rows = (before
    ? db.prepare('SELECT * FROM finance_history WHERE id < ? ORDER BY id DESC LIMIT 50').all(before)
    : db.prepare('SELECT * FROM finance_history ORDER BY id DESC LIMIT 50').all()) as Array<{
      id: number; action: string; transaction_id: number | null; before_json: string | null;
      after_json: string | null; created_at: string;
    }>;
  return rows.map(({ before_json, after_json, ...row }) => ({
    ...row, before: before_json ? JSON.parse(before_json) : null, after: after_json ? JSON.parse(after_json) : null,
  }));
}
