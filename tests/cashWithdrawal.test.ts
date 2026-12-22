import { bankFromAccountName, defaultBankTransferFee } from '../src/shared/cashTransfer.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import fs from 'node:fs';
import { createAccount } from '../src/server/services/accountService.js';
import { createTransaction, deleteTransaction, getTransaction, updateTransaction } from '../src/server/services/transactionService.js';
import { getDashboard } from '../src/server/services/dashboardService.js';
import { registerTransactionRoutes } from '../src/server/routes/transactions.js';
import { txForm, wireTxAccounts, type TxAccountRef } from '../src/web/components/modal.js';

describe('cash withdrawal and deposit', () => {
  let db: Database.Database;
  let app: ReturnType<typeof Fastify>;
  let bank: number;
  let cash: number;
  const balances = () => db.prepare('SELECT balance_idr FROM accounts ORDER BY id').all();
  const withdrawal = () => ({ kind: 'withdrawal' as const, amount_idr: 200_000, account_id: bank, to_account_id: cash, category: 'Ignored', note: '' });
  const deposit = () => ({ kind: 'deposit' as const, amount_idr: 20_000, account_id: cash, to_account_id: bank });
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(fs.readFileSync('src/server/db/schema.sql', 'utf8'));
    bank = createAccount(db, { name: 'Bank', type: 'bank', balance_idr: 1_000_000 }).id;
    cash = createAccount(db, { name: 'Tunai', type: 'cash', balance_idr: 50_000 }).id;
    app = Fastify();
    registerTransactionRoutes(app, db);
  });
  afterEach(async () => { await app.close(); db.close(); });

  it('moves bank funds into cash atomically without inflating income or expenses', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/transactions', payload: withdrawal() });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ kind: 'transfer', category: 'Tarik Tunai', account_id: bank, to_account_id: cash });
    expect(balances()).toEqual([{ balance_idr: 800_000 }, { balance_idr: 250_000 }]);
    const summary = getDashboard(db);
    expect(summary.total_cash_idr).toBe(1_050_000);
    expect(summary.income_this_month_idr).toBe(0);
    expect(summary.expense_this_month_idr).toBe(0);
  });

  it('records an external recipient and debits only the source account', async () => {
    const body = { kind: 'external_transfer', account_id: bank, amount_idr: 75_000 };
    const submit = (note: string) => app.inject({ method: 'POST', url: '/api/transactions', payload: { ...body, note } });
    expect((await submit('  ')).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/transactions', payload: { ...body, account_id: cash, note: 'Rani' } })).statusCode).toBe(400);
    const result = await submit('  Rani  ');
    expect(result.statusCode).toBe(201);
    expect(result.json()).toMatchObject({ kind: 'expense', note: 'Rani', category: 'Transfer ke Orang Lain', to_account_id: null });
    expect(balances()).toEqual([{ balance_idr: 925_000 }, { balance_idr: 50_000 }]);
    expect(getDashboard(db).expense_this_month_idr).toBe(75_000);
    expect(updateTransaction(db, result.json().id, { note: 'Adi' }).note).toBe('Adi');
    deleteTransaction(db, result.json().id);
    expect(balances()).toEqual([{ balance_idr: 1_000_000 }, { balance_idr: 50_000 }]);
  });

  it('moves money from bank to wallet and wallet to cash without affecting cash flow', async () => {
    const wallet = createAccount(db, { name: 'Wallet', type: 'e_wallet', balance_idr: 0 }).id;
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/transactions', payload });
    const topup = { kind: 'wallet_topup', account_id: bank, to_account_id: wallet, amount_idr: 100_000 };
    expect((await post({ ...topup, to_account_id: cash })).statusCode).toBe(400);
    expect((await post(topup)).json()).toMatchObject({ kind: 'transfer', category: 'Top Up e-Wallet' });
    const withdraw = { kind: 'wallet_withdrawal', account_id: wallet, to_account_id: cash, amount_idr: 40_000 };
    expect((await post({ ...withdraw, amount_idr: 110_000 })).statusCode).toBe(400);
    const result = await post(withdraw);
    expect(result.statusCode).toBe(201);
    expect(result.json()).toMatchObject({ kind: 'transfer', category: 'Tarik Tunai dari e-Wallet' });
    expect(balances()).toEqual([{ balance_idr: 900_000 }, { balance_idr: 90_000 }, { balance_idr: 60_000 }]);
    expect(getDashboard(db)).toMatchObject({ total_cash_idr: 1_050_000, income_this_month_idr: 0, expense_this_month_idr: 0 });
    deleteTransaction(db, result.json().id);
    expect(balances()).toEqual([{ balance_idr: 900_000 }, { balance_idr: 50_000 }, { balance_idr: 100_000 }]);
  });

  it('stores admin fees separately and keeps edits and reversals atomic', async () => {
    const wallet = createAccount(db, { name: 'Wallet', type: 'e_wallet', balance_idr: 0 }).id;
    const payload = { kind: 'wallet_topup', account_id: bank, to_account_id: wallet, amount_idr: 100_000, fee_idr: 2_500 };
    const post = (body: object) => app.inject({ method: 'POST', url: '/api/transactions', payload: body });
    expect((await post({ ...payload, amount_idr: 1_000_000 })).statusCode).toBe(400);
    expect((await post({ ...payload, fee_idr: -1 })).statusCode).toBe(400);
    expect(db.prepare('SELECT count(*) FROM transactions').pluck().get()).toBe(0);

    const response = await post(payload);
    expect(response.statusCode).toBe(201);
    const tx = response.json();
    const children = () => db.prepare("SELECT id, amount_idr, account_id, occurred_at FROM transactions WHERE category = 'Biaya Admin'").all();
    expect(tx.fee_idr).toBe(2_500);
    expect(children()).toEqual([expect.objectContaining({ amount_idr: 2_500, account_id: bank })]);
    expect(getDashboard(db)).toMatchObject({ income_this_month_idr: 0, expense_this_month_idr: 2_500 });
    expect(balances()).toEqual([{ balance_idr: 897_500 }, { balance_idr: 50_000 }, { balance_idr: 100_000 }]);
    const child = children()[0] as { id: number };
    expect(() => deleteTransaction(db, child.id)).toThrow(/transaksi asalnya/);
    expect(() => updateTransaction(db, child.id, { amount_idr: 1 })).toThrow(/transaksi asalnya/);
    updateTransaction(db, tx.id, { fee_idr: 1_000, occurred_at: '2026-01-06T12:00:00Z' });
    expect(children()).toEqual([expect.objectContaining({ id: child.id, amount_idr: 1_000, occurred_at: '2026-01-06T12:00:00.000Z' })]);
    updateTransaction(db, tx.id, { fee_idr: 0 });
    expect(children()).toEqual([]);
    updateTransaction(db, tx.id, { fee_idr: 500 });
    deleteTransaction(db, tx.id);
    expect(children()).toEqual([]);
    expect(balances()).toEqual([{ balance_idr: 1_000_000 }, { balance_idr: 50_000 }, { balance_idr: 0 }]);
  });

  it('suggests the latest fee only for a matching source, bank and transfer method', async () => {
    const base = { kind: 'external_transfer' as const, account_id: bank, amount_idr: 10_000,
      category: 'Transfer ke Orang Lain', note: 'Rani', destination_bank: ' BCA ', transfer_method: 'Transfer   Online' };
    createTransaction(db, { ...base, fee_idr: 6_500 });
    createTransaction(db, { ...base, transfer_method: 'BI-FAST', fee_idr: 2_500 });
    createTransaction(db, { ...base, destination_bank: 'BNI', fee_idr: 1_000 });
    const otherBank = createAccount(db, { name: 'Bank lain', type: 'bank', balance_idr: 50_000 }).id;
    createTransaction(db, { ...base, account_id: otherBank, fee_idr: 500 });
    createTransaction(db, { ...base, destination_bank: '', transfer_method: '', fee_idr: 100 });
    const lookup = async (method = 'transfer online', destination = 'bca', account = bank) => {
      const query = new URLSearchParams({ kind: 'external_transfer', account_id: String(account), destination_bank: destination, transfer_method: method });
      return (await app.inject('/api/transactions/fee-suggestion?' + query)).json();
    };
    expect(await lookup()).toEqual({ fee_idr: 6_500 });
    expect(await lookup('BI-FAST')).toEqual({ fee_idr: 2_500 });
    expect(await lookup('RTGS')).toEqual({ fee_idr: null });
    expect(await lookup('transfer online', 'bri')).toEqual({ fee_idr: null });
    expect(await lookup('transfer online', 'bca', otherBank)).toEqual({ fee_idr: 500 });
    const latest = createTransaction(db, { ...base, fee_idr: 0 });
    expect(await lookup()).toEqual({ fee_idr: 0 });
    updateTransaction(db, latest.id, { fee_idr: 7_000 });
    expect(await lookup()).toEqual({ fee_idr: 7_000 });
    deleteTransaction(db, latest.id);
    expect(await lookup()).toEqual({ fee_idr: 6_500 });
  });

  it('offers common banks and reuses custom banks from history without case duplicates', async () => {
    const tx = { kind: 'external_transfer' as const, account_id: bank, amount_idr: 10_000,
      category: 'Transfer ke Orang Lain', note: 'Rani', transfer_method: 'Transfer Online', fee_idr: 6_500 };
    createTransaction(db, { ...tx, destination_bank: 'Bank Contoh' });
    createTransaction(db, { ...tx, destination_bank: 'bank contoh' });
    const bca = createTransaction(db, { ...tx, destination_bank: ' bank  bca ' });
    expect(bca.destination_bank).toBe('BCA');
    db.prepare("UPDATE transaction_fee_routes SET destination_bank = 'Bank BCA' WHERE transaction_id = ?").run(bca.id);
    const banks = (await app.inject('/api/transactions/destination-banks')).json() as string[];
    expect(banks).toEqual(expect.arrayContaining(['BCA', 'BNI', 'BRI', 'Mandiri', 'Bank Contoh']));
    expect(banks.filter(name => name.toLowerCase() === 'bank contoh')).toHaveLength(1);
    expect(banks).not.toContain('Bank BCA');
    const response = await app.inject('/api/transactions/fee-suggestion?kind=external_transfer&account_id=' + bank + '&destination_bank=BCA&transfer_method=Transfer+Online');
    expect(response.json()).toEqual({ fee_idr: 6_500 });
  });

  it('suggests distinct previous recipients without mixing in ordinary expense notes', async () => {
    for (const note of ['Rani', 'rani', 'Adi']) {
      createTransaction(db, { kind: 'external_transfer', amount_idr: 1000, account_id: bank, note, category: 'Lainnya', fee_idr: 500 });
    }
    createTransaction(db, { kind: 'expense', amount_idr: 1000, account_id: bank, category: 'Makanan', note: 'Kopi' });
    const recipients = (await app.inject('/api/transactions/notes?kind=external_transfer')).json();
    expect(recipients.map((name: string) => name.toLowerCase())).toEqual(['adi', 'rani']);
    expect((await app.inject('/api/transactions/notes?kind=expense')).json()).toEqual(['Kopi']);
    expect(getDashboard(db).expense_this_month_idr).toBe(5_500);
  });

  it('rejects moving funds to the same account even with an admin fee', async () => {
    const result = await app.inject({ method: 'POST', url: '/api/transactions', payload: {
      kind: 'transfer', amount_idr: 10_000, account_id: bank, to_account_id: bank, fee_idr: 2_500,
    } });
    expect(result.statusCode).toBe(400);
    expect(balances()).toEqual([{ balance_idr: 1_000_000 }, { balance_idr: 50_000 }]);
    expect(db.prepare('SELECT count(*) FROM transactions').pluck().get()).toBe(0);
  });

  it('corrects both balances when edited and restores both when deleted', () => {
    const tx = createTransaction(db, withdrawal());
    updateTransaction(db, tx.id, { amount_idr: 300_000 });
    expect(balances()).toEqual([{ balance_idr: 700_000 }, { balance_idr: 350_000 }]);
    deleteTransaction(db, tx.id);
    expect(balances()).toEqual([{ balance_idr: 1_000_000 }, { balance_idr: 50_000 }]);
    expect(getTransaction(db, tx.id)).toBeUndefined();
  });

  it('moves cash into the bank as a transfer and keeps the deposit category on edit', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/transactions', payload: deposit() });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ kind: 'transfer', category: 'Setor Tunai', account_id: cash, to_account_id: bank });
    expect(balances()).toEqual([{ balance_idr: 1_020_000 }, { balance_idr: 30_000 }]);
    const summary = getDashboard(db);
    expect(summary).toMatchObject({ total_cash_idr: 1_050_000, income_this_month_idr: 0, expense_this_month_idr: 0 });
    const id = response.json().id;
    expect(updateTransaction(db, id, { amount_idr: 25_000, category: 'Pindah Dana' }).category).toBe('Setor Tunai');
    expect(balances()).toEqual([{ balance_idr: 1_025_000 }, { balance_idr: 25_000 }]);
    deleteTransaction(db, id);
    expect(balances()).toEqual([{ balance_idr: 1_000_000 }, { balance_idr: 50_000 }]);
  });

  it.each(['wrong direction', 'inactive bank', 'insufficient cash'] as const)('rejects deposits with %s without changing either account', async (scenario) => {
    if (scenario === 'inactive bank') db.prepare('UPDATE accounts SET is_active = 0 WHERE id = ?').run(bank);
    const input = scenario === 'wrong direction' ? { ...deposit(), account_id: bank, to_account_id: cash }
      : scenario === 'insufficient cash' ? { ...deposit(), amount_idr: 60_000 } : deposit();
    const before = balances();
    expect((await app.inject({ method: 'POST', url: '/api/transactions', payload: input })).statusCode).toBe(400);
    expect(balances()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) FROM transactions').pluck().get()).toBe(0);
  });

  it.each(['wrong source', 'wrong destination', 'inactive source', 'inactive destination', 'insufficient balance', 'missing destination'] as const)('rejects %s without changing either balance', async (scenario) => {
    if (scenario === 'wrong source') db.prepare("UPDATE accounts SET type = 'e_wallet' WHERE id = ?").run(bank);
    if (scenario === 'wrong destination') db.prepare("UPDATE accounts SET type = 'bank' WHERE id = ?").run(cash);
    if (scenario === 'inactive source') db.prepare('UPDATE accounts SET is_active = 0 WHERE id = ?').run(bank);
    if (scenario === 'inactive destination') db.prepare('UPDATE accounts SET is_active = 0 WHERE id = ?').run(cash);
    const before = balances();
    const payload = { ...withdrawal(), ...(scenario === 'insufficient balance' ? { amount_idr: 2_000_000 } : {}), ...(scenario === 'missing destination' ? { to_account_id: null } : {}) };
    expect((await app.inject({ method: 'POST', url: '/api/transactions', payload })).statusCode).toBe(400);
    expect(balances()).toEqual(before);
    expect(db.prepare('SELECT * FROM transactions').all()).toEqual([]);
  });
});

describe('default bank transfer fees', () => {
  it('uses the chosen method only for different banks and leaves unknown fees blank', () => {
    expect(defaultBankTransferFee('Bank BCA', 'bca', 'Transfer Online')).toBe(0);
    expect(defaultBankTransferFee('BNI', 'BRI', 'Transfer Online')).toBe(6500);
    expect(defaultBankTransferFee('BNI', 'BRI', 'BI-FAST')).toBe(2500);
    expect(defaultBankTransferFee('BNI', 'BRI', '')).toBeNull();
    expect(defaultBankTransferFee('', 'BRI', 'BI-FAST')).toBeNull();
    expect(bankFromAccountName('Rekening BCA - gaji')).toBe('BCA');
    expect(bankFromAccountName('Rekening gaji')).toBe('');
    expect(bankFromAccountName('CIMB Niaga / BCA')).toBe('');
  });
});

describe('withdrawal account choices', () => {
  const accounts: TxAccountRef[] = [
    { id: 1, name: 'Bank', type: 'bank', is_active: 1 },
    { id: 2, name: 'Tunai', type: 'cash', is_active: 1 },
    { id: 3, name: 'E-wallet', type: 'e_wallet', is_active: 1 },
    { id: 4, name: 'Tunai lama', type: 'cash', is_active: 0 },
  ];

  it('offers the withdrawal option and preserves the cash destination when editing', () => {
    expect(txForm(accounts)).toContain('<option value="withdrawal" >Tarik Tunai</option>');
    const edit = txForm(accounts, 'withdrawal', { account_id: 1, to_account_id: 2, category: 'Tarik Tunai', lockKind: true, lockAccounts: true });
    expect(edit).toContain('Tarik Tunai — tidak bisa diubah');
    expect(edit).toContain('Ke akun: Tunai');
    expect(edit).toContain('id="f-cat" disabled');
  });

  it('offers the deposit option and keeps its category fixed when editing', () => {
    expect(txForm(accounts)).toContain('<option value="deposit" >Setor Tunai</option>');
    const edit = txForm(accounts, 'deposit', { account_id: 2, to_account_id: 1, category: 'Setor Tunai', lockKind: true, lockAccounts: true });
    expect(edit).toContain('Setor Tunai — tidak bisa diubah');
    expect(edit).toContain('Ke akun: Bank');
    expect(edit).toContain('id="f-cat" disabled');
  });

  it.each([true, false])('filters to active bank and cash accounts and handles missing cash (available=%s)', (hasCash) => {
    const nodes: Record<string, any> = {
      '#f-kind': { value: 'withdrawal', addEventListener() {} },
      '#f-acc': { tagName: 'SELECT', value: '3', innerHTML: '', addEventListener() {} },
      '#f-to': { value: '1', innerHTML: '' },
      '#f-to-wrap': { style: {} }, '#f-withdrawal-hint': {}, '#f-save': {},
      'label[for="f-acc"]': {}, 'label[for="f-to"]': {},
    };
    wireTxAccounts({ querySelector: (s: string) => nodes[s] } as unknown as HTMLElement, hasCash ? accounts : accounts.filter((a) => a.type !== 'cash'));
    expect(nodes['#f-acc'].innerHTML).toBe('<option value="1">Bank</option>');
    expect(nodes['#f-to'].innerHTML).toBe(hasCash ? '<option value="2">Tunai</option>' : '<option value="">Belum ada akun tunai aktif</option>');
    expect(nodes['#f-save'].disabled).toBe(!hasCash);
    expect(nodes['#f-to-wrap'].style.display).toBe('block');
  });
});
