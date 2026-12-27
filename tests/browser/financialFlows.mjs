import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { buildApp } from '../../dist/server/app.js';
import { closeDatabase } from '../../dist/server/db/database.js';

Object.assign(process.env, {
  NODE_ENV: 'production', APP_PASSWORD: 'financial-fixture-password',
  SESSION_SECRET: 'financial-fixture-session-secret-for-ci', DATABASE_PATH: ':memory:',
  PORTFOLIO_SNAPSHOT_PATH: '', SEED_WALLETS: '[]', LOG_LEVEL: 'silent',
  DEBANK_ACCESS_KEY: '', JUPITER_API_KEY: '',
});
// Provider availability is covered with separate fixtures. No test sends an on-chain order.
globalThis.fetch = async () => new Response('{}', { status: 503 });
const { app, db } = await buildApp();
let browser;
try {
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  browser = await chromium.launch({ executablePath: process.env.FINTRACK_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ baseURL: url, serviceWorkers: 'block', hasTouch: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const dialog = page.getByRole('dialog');
  const balance = (id) => db.prepare('SELECT balance_idr FROM accounts WHERE id = ?').pluck().get(id);
  const tx = (note) => db.prepare('SELECT * FROM transactions WHERE note = ?').get(note);
  const todayWita = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const date = `${todayWita}T12:34`;

  async function checkDialog(action, type, message) {
    const observed = page.waitForEvent('dialog').then(async (event) => {
      const result = [event.type(), event.message()];
      await event.accept();
      return result;
    });
    await action();
    const [actualType, actualMessage] = await observed;
    assert.equal(actualType, type);
    assert.match(actualMessage, message);
  }

  async function save() {
    await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
  }

  await page.goto('/#/portofolio');
  const password = page.getByLabel('Kode akses');
  await password.waitFor();
  await page.locator('#go').click();
  await page.getByRole('alert').getByText('Isi dulu kode aksesnya.').waitFor();
  await password.fill('incorrect');
  await page.locator('#pw-toggle').click();
  assert.equal(await password.getAttribute('type'), 'text');
  await page.locator('#pw-toggle').click();
  assert.equal(await password.getAttribute('type'), 'password');
  await password.press('Enter');
  await page.getByRole('alert').filter({ hasText: /salah/i }).waitFor();
  await password.fill(process.env.APP_PASSWORD);
  await page.locator('#go').click();
  await page.waitForURL('**/#/');
  const theme = page.getByRole('switch');
  const dark = await theme.getAttribute('aria-checked');
  await theme.click();
  assert.notEqual(await theme.getAttribute('aria-checked'), dark);
  await page.reload();
  assert.notEqual(await theme.getAttribute('aria-checked'), dark);

  await page.locator('#sidebar a[href="#/akun"]').click();
  const accounts = [
    { name: 'Bank QA', type: 'bank', opening: '1000000', id: 1 },
    { name: 'Wallet QA', type: 'e_wallet', opening: '250000', id: 2 },
    { name: 'Tunai QA', type: 'cash', opening: '50000', id: 3 },
  ];
  for (const { name, type, opening, id } of accounts) {
    await page.locator('#btn-add').click();
    if (id === 1) {
      await dialog.getByLabel('Nama').fill('   ');
      await checkDialog(() => dialog.locator('#c-save').click(), 'alert', /Isi nama akun/);
      assert.equal(db.prepare('SELECT COUNT(*) FROM accounts').pluck().get(), 0);
    }
    await dialog.getByLabel('Nama').fill(name);
    await dialog.getByLabel('Tipe').selectOption(type);
    await dialog.getByLabel('Saldo awal').fill(opening);
    await save();
    assert.equal(balance(id), Number(opening));
  }

  await page.locator('[data-edit="1"]').click();
  await dialog.getByLabel('Nama').fill('Bank QA Baru');
  const deposit = await context.request.post('/api/transactions', {
    data: { kind: 'income', amount_idr: 10000, account_id: 1, category: 'Gaji', note: 'Setoran lintas sesi', occurred_at: date },
  });
  assert.equal(deposit.status(), 201);
  await save();
  assert.equal(balance(1), 1010000);
  db.exec("INSERT INTO accounts (id, name, type, balance_idr, is_active) VALUES (4, 'Arsip QA', 'bank', 0, 0)");
  for (const input of [
    { kind: 'income', account_id: 4 },
    { kind: 'transfer', account_id: 1, to_account_id: 4 },
  ]) {
    const rejected = await context.request.post('/api/transactions', { data: { ...input, amount_idr: 1 } });
    assert.equal(rejected.status(), 400);
    assert.match((await rejected.json()).error, /akun yang aktif/);
  }
  assert.deepEqual([balance(1), balance(4)], [1010000, 0]);

  await page.locator('#sidebar a[href="#/transaksi"]').click();
  await page.locator('#tx-month-content[aria-busy="false"]').waitFor();
  const month = await page.locator('#t-month').inputValue();
  await page.locator('#tx-prev').click();
  assert.notEqual(await page.locator('#t-month').inputValue(), month);
  await page.locator('#tx-next').click();
  assert.equal(await page.locator('#t-month').inputValue(), month);
  await page.locator('#t-month').fill(todayWita.slice(0, 7));

  let submissions = 0;
  await page.route('**/api/transactions', async (route) => {
    if (route.request().method() === 'POST') {
      submissions++;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await route.continue();
  });
  async function openTx(kind, note, amount, from, to) {
    await page.locator('#btn-record').click();
    await dialog.locator('#f-kind').selectOption(kind);
    await dialog.locator('#f-amount').fill(amount);
    await dialog.locator('#f-acc').selectOption(from);
    if (to) await dialog.locator('#f-to').selectOption(to);
    await dialog.locator('#f-note').fill(note);
    await dialog.locator('#f-date').fill(date);
  }

  await openTx('expense', 'Belanja QA', '12345', '1');
  assert.equal(await dialog.locator('#f-acc option[value="4"]').count(), 0);
  await dialog.locator('#f-cat-add').click();
  await dialog.locator('#f-cat-cancel').click();
  await dialog.locator('#f-cat-add').click();
  await dialog.locator('#f-cat-name').fill('Belanja QA');
  await dialog.locator('#f-cat-save').click();
  await dialog.locator('#f-cat option').filter({ hasText: /^Belanja QA$/ }).waitFor({ state: 'attached' });
  assert.equal(await dialog.locator('#f-cat').inputValue(), 'Belanja QA');
  await dialog.locator('#f-save').evaluate((button) => { button.click(); button.click(); });
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(submissions, 1);
  assert.equal(balance(1), 997655);
  const expense = tx('Belanja QA');
  assert.equal(expense.amount_idr, 12345);
  assert.equal(expense.occurred_at, `${todayWita}T04:34:00.000Z`);

  await openTx('income', 'Gaji QA', '150000', '1');
  const otherDay = `${todayWita.slice(0, 7)}-${todayWita.endsWith('-01') ? '02' : '01'}`;
  await dialog.locator('#f-date').fill(`${otherDay}T12:34`);
  await save();
  assert.equal(balance(1), 1147655);

  await openTx('expense', 'belan', '12345', '1');
  const suggestions = dialog.getByRole('group', { name: 'Saran catatan' });
  await dialog.locator('#f-note').focus();
  await suggestions.getByRole('button', { name: 'Belanja QA', exact: true }).click();
  assert.equal(await dialog.locator('#f-note').inputValue(), 'Belanja QA');
  await suggestions.waitFor({ state: 'hidden' });
  assert.equal(submissions, 2);
  await dialog.locator('#f-kind').selectOption('income');
  await dialog.locator('#f-note').fill('gaj');
  await suggestions.getByRole('button', { name: 'Gaji QA', exact: true }).waitFor();
  assert.equal(await suggestions.getByRole('button', { name: 'Belanja QA', exact: true }).count(), 0);
  await dialog.getByRole('button', { name: 'Tutup' }).click();

  await openTx('transfer', 'Transfer QA', '25000', '1', '2');
  assert.equal(await dialog.locator('#f-to option[value="1"]').count(), 0);
  await save();
  assert.deepEqual([balance(1), balance(2)], [1122655, 275000]);
  await openTx('withdrawal', 'Tarik tunai QA', '50000', '1', '3');
  assert.equal(await dialog.locator('#f-to option').count(), 1);
  await save();
  assert.deepEqual([balance(1), balance(3)], [1072655, 100000]);
  assert.equal(tx('Tarik tunai QA').category, 'Tarik Tunai');

  await openTx('expense', 'Saldo kurang QA', '0', '1');
  await checkDialog(() => dialog.locator('#f-save').click(), 'alert', /lebih dari 0/);
  await dialog.locator('#f-amount').fill('9007199254740992');
  await checkDialog(() => dialog.locator('#f-save').click(), 'alert', /melebihi batas/);
  await dialog.locator('#f-amount').fill('9999999');
  await checkDialog(() => dialog.locator('#f-save').click(), 'alert', /Insufficient balance/i);
  assert.equal(tx('Saldo kurang QA'), undefined);
  assert.equal(balance(1), 1072655);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const day = page.locator(`[data-day="${todayWita}"]`);
  const dayDetail = page.locator('#tx-day-detail');
  const incomeTotal = page.getByRole('button', { name: 'Pemasukan', exact: true });
  const expenseTotal = page.getByRole('button', { name: 'Pengeluaran', exact: true });
  const dailyGroups = dayDetail.locator('[data-cashflow-day]');
  await incomeTotal.click();
  await dayDetail.getByRole('heading', { name: 'Pemasukan per hari' }).waitFor();
  assert.equal(await incomeTotal.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.tx-calendar').count(), 0);
  assert.deepEqual(await dailyGroups.evaluateAll((groups) => groups.map((group) => group.dataset.cashflowDay)),
    [todayWita, otherDay].sort().reverse());
  await dailyGroups.locator(`[data-edit-id="${tx('Gaji QA').id}"]`).waitFor();
  assert.equal(await dailyGroups.locator(`[data-edit-id="${expense.id}"]`).count(), 0);
  assert.equal(await dailyGroups.getByText('Transfer QA', { exact: true }).count(), 0);
  await expenseTotal.click();
  await dayDetail.getByRole('heading', { name: 'Pengeluaran per hari' }).waitFor();
  assert.equal(await dailyGroups.count(), 1);
  await dailyGroups.locator(`[data-edit-id="${expense.id}"]`).waitFor();
  await page.locator('#t-search').fill('QQ tidak ada');
  await dayDetail.getByText('Tidak ada pengeluaran yang cocok di bulan ini.').waitFor();
  await page.locator('#t-search').clear();
  await dayDetail.getByRole('button', { name: 'Kembali ke kalender' }).click();
  await day.waitFor();
  assert.equal(await expenseTotal.getAttribute('aria-pressed'), 'false');
  assert.equal(await expenseTotal.evaluate((button) => button === document.activeElement), true);
  await day.click();
  await dayDetail.locator('[data-sort="amount"]').click();
  assert.equal(await dayDetail.locator('th[aria-sort="descending"] [data-sort="amount"]').count(), 1);
  await dayDetail.locator('[data-sort="date"]').click();
  assert.equal(await dayDetail.locator('th[aria-sort="descending"] [data-sort="date"]').count(), 1);
  await page.locator('#t-cat').selectOption('Belanja QA');
  await page.locator('#t-acc').selectOption('1');
  await page.locator('#t-search').fill('QQ tidak ada');
  await page.getByText('Tidak ada transaksi yang cocok di bulan ini.').waitFor();
  await page.locator('#t-search').fill('Belanja');
  await day.click();
  await dayDetail.getByText('Belanja QA', { exact: true }).first().waitFor();
  await page.locator('#btn-privat').click();
  await dayDetail.getByText('••••••', { exact: true }).first().waitFor();
  assert.doesNotMatch(await day.getAttribute('aria-label'), /Rp/);
  await page.locator('#btn-privat').click();
  await dayDetail.locator(`[data-edit-id="${expense.id}"]`).click();
  await dialog.locator('#f-amount').fill('23456');
  await save();
  assert.equal(balance(1), 1061544);
  const [deleted] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith(`/api/transactions/${expense.id}`) && response.request().method() === 'DELETE'),
    checkDialog(() => dayDetail.locator(`[data-del="${expense.id}"]`).click(), 'confirm', /Hapus transaksi/),
  ]);
  assert.equal(deleted.status(), 200);
  assert.equal(tx('Belanja QA'), undefined);
  assert.equal(balance(1), 1085000);
  const dashboard = await (await context.request.get(`/api/dashboard?month=${todayWita.slice(0, 7)}`)).json();
  assert.equal(dashboard.income_this_month_idr, 160000);
  assert.equal(dashboard.expense_this_month_idr, 0);
  assert.equal(dashboard.total_cash_idr, 1460000);
  console.log('PASS login, theme, three account types, safe account edit, financial entries, transaction filters and privacy');

  const address = '11111111111111111111111111111111';
  db.prepare("INSERT INTO wallets (id, label, address, network_type) VALUES (1, 'Solana QA', ?, 'solana')").run(address);
  db.exec(`INSERT INTO fx_cache (pair, rate) VALUES ('USDIDR', 16000);
    INSERT INTO assets (type, symbol, qty) VALUES ('crypto', 'QA-COIN', '1200.5');
    INSERT INTO price_cache (symbol, price_idr, source) VALUES ('QA-COIN', 1000, 'manual');
    INSERT INTO lp_positions (wallet_id, pool_address, chain_id, protocol, pair, position_value_usd, unclaimed_fees_usd, pool_tvl_usd) VALUES
      (1, 'pool-qa-one', 'solana', 'Meteora DLMM', 'QA/USDC', 10, 3, 50),
      (1, 'pool-qa-two', 'solana', 'Meteora DLMM', 'QB/USDC', 20, 1, 100);
    INSERT INTO wallet_positions (wallet_id, chain_id, kind, protocol, symbol, name, amount, price_usd, value_usd, meta) VALUES
      (1, 'solana', 'token', 'fixture', 'QA-WALLET', 'Token QA', '20', 1, 20, '{}'),
      (1, 'solana', 'token', 'fixture', 'QA-DUST', 'Dust QA', '1', 0.1, 0.1, '{}'),
      (1, 'solana', 'defi', 'meteora', 'QA-ORDER', 'Limit QA', '10', 1, 10, '{"output_symbol":"USDC"}');`);
  await page.locator('#sidebar a[href="#/portofolio"]').click();
  await page.locator('[data-position-tab="assets"]').press('End');
  await page.locator('#panel-orders').waitFor();
  await page.locator('#panel-orders [data-defi]').first().click();
  await dialog.getByText('Total terkunci').waitFor();
  await dialog.getByRole('button', { name: 'Tutup' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('[data-position-tab="orders"]').press('ArrowLeft');
  for (const [sort, pair] of [['fees', 'QA/USDC'], ['pool', 'QB/USDC'], ['tvl', 'QB/USDC']]) {
    await page.locator(`[data-lpsort="${sort}"]`).click();
    await page.locator('#panel-lp table:has([data-lpsort]) tbody tr').first().getByText(pair).waitFor();
  }
  await page.locator('[data-position-tab="lp"]').press('Home');
  await page.locator('[data-asset-sort="nama"]').click();
  await page.locator('tr[data-edit="QA-COIN"]').waitFor();
  await page.locator('[data-live-subtotal]').waitFor();
  await page.locator('[data-f="Crypto"]').click();
  await page.locator('[data-f="Crypto"][aria-pressed="true"]').waitFor();
  const cryptoFilter = page.locator('[aria-label="Hasil filter Crypto"]');
  assert.match(await cryptoFilter.locator('[data-live-crypto]').textContent(), /2\.224\.500/);
  assert.match(await cryptoFilter.locator('[data-live-direct]').textContent(), /1\.520\.500/);
  assert.match(await cryptoFilter.locator('.between').filter({ has: page.locator('[data-open-position="lp"]') }).textContent(), /544\.000/);
  assert.match(await cryptoFilter.locator('.between').filter({ has: page.locator('[data-open-position="orders"]') }).textContent(), /160\.000/);
  await cryptoFilter.getByRole('button', { name: 'Posisi LP' }).click();
  await page.locator('#panel-lp').waitFor();
  await page.locator('#tab-assets').click();
  await cryptoFilter.getByRole('button', { name: 'Limit order & DeFi' }).click();
  await page.locator('#panel-orders').waitFor();
  await page.locator('#tab-assets').click();
  for (const [type, symbol] of [['saham', 'BUAT.JK'], ['reksadana', 'BUAT-RD']]) {
    await page.locator('#btn-add').click();
    await dialog.locator('#a-type').selectOption(type);
    await dialog.locator('#a-sym').fill(symbol);
    await dialog.locator('#a-qty').fill('1200');
    await dialog.locator('#a-cost').fill('2400000');
    await save();
    const row = page.locator(`tr[data-edit="${symbol}"]`);
    await row.click();
    assert.equal(db.prepare('SELECT total_cost_idr FROM assets WHERE symbol = ?').pluck().get(symbol), 2400000);
    await dialog.locator('#d-edit').click();
    await checkDialog(() => dialog.locator('#a-del').click(), 'confirm', /Hapus aset/);
    await dialog.waitFor({ state: 'hidden' });
    await row.waitFor({ state: 'hidden' });
    assert.equal(db.prepare('SELECT qty FROM assets WHERE symbol = ?').pluck().get(symbol), undefined);
  }
  await page.locator('details[data-panel="insights"] summary').click();
  assert.equal(await page.locator('details[data-panel="insights"]').getAttribute('open'), '');
  await page.locator('details[data-panel="risk"] summary').click();
  assert.equal(await page.locator('details[data-panel="risk"]').getAttribute('open'), '');
  let refreshes = 0;
  await page.route('**/api/prices/refresh', (route) => {
    refreshes++;
    return route.fulfill({ json: { ok: true } });
  });
  const priceRefreshed = page.waitForResponse('**/api/prices/refresh');
  await page.locator('#btn-sync').evaluate((button) => { button.click(); button.click(); });
  await priceRefreshed;
  assert.equal(refreshes, 1);

  const walletRow = page.locator('tr[data-cost]').filter({ hasText: 'QA-WALLET' });
  await walletRow.click();
  await dialog.locator('#d-cost').click();
  await dialog.locator('#c-buy').fill('12000');
  await save();
  assert.equal(db.prepare("SELECT buy_price_idr FROM cost_basis WHERE symbol = 'QA-WALLET'").pluck().get(), 12000);
  await walletRow.click();
  await dialog.locator('#d-cost').click();
  await dialog.locator('#c-del').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(db.prepare("SELECT buy_price_idr FROM cost_basis WHERE symbol = 'QA-WALLET'").pluck().get(), undefined);

  for (const symbol of ['QA-COIN', 'QA-WALLET']) {
    const manual = symbol === 'QA-COIN';
    await (manual ? page.locator('tr[data-edit="QA-COIN"]') : walletRow).click();
    await dialog.getByRole('button', { name: 'Withdraw' }).click();
    await dialog.locator('#w-bank').selectOption({ label: 'Bank QA Baru' });
    if (manual) {
      await dialog.locator('#w-qty').fill('9999');
      await dialog.locator('#w-amount').fill('1234');
      await dialog.getByRole('button', { name: 'Withdraw' }).click();
      await dialog.getByRole('status').getByText(/melebihi saldo/).waitFor();
      assert.equal(balance(1), 1085000);
      await dialog.locator('#w-qty').fill('1.000,25');
    } else {
      assert.equal(await dialog.locator('#w-qty').isVisible(), false);
    }
    await dialog.locator('#f-date').fill(date);
    await dialog.locator('#w-amount').fill('1234');
    await dialog.getByRole('button', { name: 'Withdraw' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  assert.equal(balance(1), 1087468);
  assert.equal(db.prepare("SELECT qty FROM assets WHERE symbol = 'QA-COIN'").pluck().get(), '200.25');
  assert.equal(db.prepare("SELECT amount FROM wallet_positions WHERE symbol = 'QA-WALLET'").pluck().get(), '20');
  const afterWithdrawal = await (await context.request.get(`/api/dashboard?month=${todayWita.slice(0, 7)}`)).json();
  assert.equal(afterWithdrawal.income_this_month_idr, 160000);
  console.log('PASS portfolio filters, sort, tabs, limit order details, price refresh button, wallet cost basis and manual/wallet withdrawals');

  await page.locator('#sidebar a[href="#/akun"]').click();
  const walletStatus = page.locator('#wallet-sync-1');
  const statusDetails = walletStatus.getByText('Sync terakhir:', { exact: false });
  await walletStatus.locator('summary').waitFor();
  assert.equal(await statusDetails.isVisible(), false);
  await walletStatus.locator('summary').click();
  await statusDetails.waitFor();
  await walletStatus.getByText(/Saldo, staking, LP/).waitFor();
  await walletStatus.locator('summary').click();
  await statusDetails.waitFor({ state: 'hidden' });
  await page.locator('[data-whidden="1"]').click();
  await page.locator('#whidden-1').getByText('QA-DUST', { exact: false }).waitFor();
  await page.locator('[data-whidden="1"]').click();
  await page.locator('#whidden-1').waitFor({ state: 'hidden' });
  await page.locator('[data-copy]').click();
  await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, address);
  await page.route('**/api/wallets/registry/1/sync', (route) => route.fulfill({ json: { ok: true } }));
  const walletSynced = page.waitForResponse('**/api/wallets/registry/1/sync');
  await page.locator('[data-wsync="1"]').click();
  assert.equal((await walletSynced).status(), 200);
  await page.locator('#btn-wadd').click();
  await dialog.locator('#w-label').fill('Tambahan QA');
  await dialog.locator('#w-addr').fill('alamat salah');
  await checkDialog(() => dialog.locator('#w-save').click(), 'alert', /address/i);
  const evm = '0x000000000000000000000000000000000000dead';
  await dialog.locator('#w-addr').fill(evm);
  await save();
  assert.equal(db.prepare('SELECT network_type FROM wallets WHERE address = ?').pluck().get(evm), 'evm');
  await page.locator('[data-wedit="2"]').click();
  await dialog.locator('#w-label').fill('EVM QA');
  await save();
  assert.equal(db.prepare('SELECT label FROM wallets WHERE id = 2').pluck().get(), 'EVM QA');
  const [removedWallet] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/wallets/registry/2') && response.request().method() === 'DELETE'),
    checkDialog(() => page.locator('[data-wdel="2"]').click(), 'confirm', /Hapus wallet/),
  ]);
  assert.equal(removedWallet.status(), 200);
  assert.equal(db.prepare('SELECT COUNT(*) FROM wallets').pluck().get(), 1);

  // Commit the transaction on the server, then drop the response seen by the browser.
  await page.route('**/api/transactions', async (route) => {
    const committed = await route.fetch();
    assert.equal(committed.status(), 201);
    await route.abort();
  }, { times: 1 });
  await openTx('expense', 'Simpan putus QA', '15000', '1');
  await dialog.locator('#f-cat').selectOption('Makan');
  await checkDialog(() => dialog.locator('#f-save').click(), 'alert', /belum terkonfirmasi/);
  assert.equal(balance(1), 1072468);
  await dialog.getByRole('button', { name: 'Tutup' }).click();
  await page.locator('#sidebar a[href="#/kelola"]').click();
  await page.reload();
  await page.getByRole('heading', { name: 'Simpan tertunda' }).waitFor();
  await page.getByRole('button', { name: 'Coba lagi' }).click();
  await page.getByRole('heading', { name: 'Simpan tertunda' }).waitFor({ state: 'hidden' });
  assert.equal(db.prepare("SELECT COUNT(*) FROM transactions WHERE note = 'Simpan putus QA'").pluck().get(), 1);
  assert.equal(balance(1), 1072468);
  await page.getByText(/Simpan putus QA/).waitFor();

  await page.locator('#finance-reconcile').click();
  await dialog.getByLabel('Saldo aktual').fill('1100000');
  assert.equal(await dialog.getByLabel('Saldo aktual').inputValue(), '1.100.000');
  await dialog.getByText(/Selisih.*27.532/).waitFor();
  await dialog.getByLabel('Alasan koreksi').fill('Saldo aktual rekening QA');
  await save();
  await page.getByText('Saldo aktual rekening QA').waitFor();
  assert.equal(balance(1), 1100000);

  await page.locator('#finance-budget').click();
  await dialog.getByLabel('Kategori pengeluaran').fill('Makan');
  await dialog.getByLabel('Batas anggaran').fill('50000');
  await save();
  await page.getByText(/Terpakai.*15.000.*50.000/).waitFor();
  await page.getByText(/Sisa.*35.000/).waitFor();

  await page.locator('#finance-recurring').click();
  await dialog.getByLabel('Nama jadwal').fill('Gaji rutin QA');
  await dialog.getByLabel('Jenis').selectOption('income');
  await dialog.getByLabel('Kategori').fill('Gaji');
  await dialog.getByLabel('Nominal').fill('100000');
  await save();
  assert.equal(tx('Gaji rutin QA'), undefined);
  await page.getByRole('button', { name: 'Periksa dan catat' }).click();
  await dialog.getByLabel('Nominal').fill('125000');
  await save();
  assert.equal(tx('Gaji rutin QA').amount_idr, 125000);
  assert.equal(balance(1), 1225000);
  await page.getByRole('button', { name: 'Periksa dan catat' }).waitFor({ state: 'hidden' });
  console.log('PASS finance history, reconciliation, budget spending, recurring drafts and retry after a committed response is lost');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#bottomnav a[href="#/kelola"]').waitFor();
  await page.locator('#bottomnav a[href="#/transaksi"]').click();
  await openTx('expense', 'simpan put', '1000', '1');
  await dialog.locator('#f-note').focus();
  await suggestions.getByRole('button', { name: 'Simpan putus QA', exact: true }).tap();
  assert.equal(await dialog.locator('#f-note').inputValue(), 'Simpan putus QA');
  await save();
  assert.equal(db.prepare("SELECT COUNT(*) FROM transactions WHERE note = 'Simpan putus QA'").pluck().get(), 2);
  const beforeDeposit = [balance(1), balance(3)];
  await openTx('deposit', 'Setor tunai QA', '20000', '3', '1');
  assert.deepEqual(await dialog.locator('#f-acc option').allTextContents(), ['Tunai QA']);
  assert.deepEqual(await dialog.locator('#f-to option').allTextContents(), ['Bank QA Baru']);
  await save();
  assert.equal(tx('Setor tunai QA').category, 'Setor Tunai');
  assert.deepEqual([balance(1), balance(3)], [beforeDeposit[0] + 20000, beforeDeposit[1] - 20000]);
  await page.locator('#bottomnav a[href="#/"]').click();
  await page.locator('[data-add-acc]').click();
  await dialog.getByRole('button', { name: 'Tutup' }).click();
  await page.locator('[data-acc="1"]').click();
  await page.waitForURL('**/#/akun');
  await page.route('**/api/auth/logout', (route) => route.fulfill({
    status: 429, json: { error: 'Terlalu banyak permintaan' },
  }), { times: 1 });
  await checkDialog(() => page.locator('#btn-logout').click(), 'alert', /Belum berhasil keluar/);
  assert.match(page.url(), /#\/akun$/);
  await page.locator('#btn-logout').click();
  await page.waitForURL('**/#/masuk');
  assert.equal((await context.request.get('/api/accounts')).status(), 401);
  console.log('PASS wallet registry, hidden positions, clipboard, wallet sync button, mobile navigation and logout');
  assert.deepEqual(pageErrors, []);
} finally {
  await browser?.close();
  await app.close();
  closeDatabase();
}
