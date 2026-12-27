import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright-core';
import { buildApp } from '../../dist/server/app.js';
import { closeDatabase } from '../../dist/server/db/database.js';
import { emitLivePortfolio, sseClientCount } from '../../dist/server/services/sse.js';
import { getUnifiedPortfolio } from '../../dist/server/services/portfolioService.js';

Object.assign(process.env, {
  NODE_ENV: 'production', APP_PASSWORD: 'browser-fixture-password',
  SESSION_SECRET: 'browser-fixture-session-secret-for-ci', DATABASE_PATH: ':memory:',
  PORTFOLIO_SNAPSHOT_PATH: '', SEED_WALLETS: '[]', LOG_LEVEL: 'silent', DEBANK_ACCESS_KEY: '',
});

const html = fs.readFileSync('dist/public/index.html', 'utf8');
const entry = html.match(/\/assets\/index-[^"']+\.js/)?.[0];
assert.ok(entry, 'production index must have a hashed entry script');
const bundle = fs.readFileSync(`dist/public${entry}`, 'utf8');
const oldWorker = fs.readFileSync('dist/public/sw.js', 'utf8').replace(/fintrack-shell-v\d+/, 'fintrack-shell-browser-previous');
const oldEntry = '/assets/index-previous-release.js';
const previousBundle = (source) => source.replaceAll(entry.split('/').at(-1), oldEntry.split('/').at(-1));
const { app, db } = await buildApp();
let browser;
let proxy;
try {
  db.exec(`INSERT INTO assets (symbol, type, qty) VALUES ('RD66', 'reksadana', '1'), ('BBCA.JK', 'saham', '10');
    INSERT INTO accounts (name, type, balance_idr) VALUES ('Bank uji', 'bank', 100000);
    INSERT INTO wallets (id, label, address, network_type) VALUES (1, 'Wallet uji', 'fixture', 'solana');
    INSERT INTO lp_positions (wallet_id, pool_address, chain_id, protocol, pair, position_value_usd, unclaimed_fees_usd)
      VALUES (1, 'fixture-pool', 'solana', 'Meteora DLMM', 'TEST/USDC', 100, 2);
    INSERT INTO fx_cache (pair, rate) VALUES ('USDIDR', 16000);`);
  const now = Date.now();
  const positions = [{ pool_address: 'fixture-pool', position_address: 'fixture-position', lower_bin: -10,
    upper_bin: 10, active_bin: 11, in_range: false, token_x_mint: 'fixture-x', token_y_mint: 'fixture-y', fee_x: '0.12345', fee_y: '1234567890123.987654321' }];
  db.prepare('INSERT INTO meteora_dlmm_snapshots (wallet_id, wallet_address, attempted_at, synced_at, positions_json) VALUES (1, ?, ?, ?, ?)')
    .run('fixture', now, now, JSON.stringify(positions));

  const upstreamBase = await app.listen({ port: 0, host: '127.0.0.1' });
  let previousRelease = true;
  proxy = http.createServer((req, res) => {
    const pathname = new URL(req.url, upstreamBase).pathname;
    if (previousRelease && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      res.end(html.replace(entry, oldEntry));
      return;
    }
    if (previousRelease && pathname === oldEntry) {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(`${previousBundle(bundle)}\ndocument.body.dataset.previousRelease = 'loaded';`);
      return;
    }
    // Lazy chunks can import the entry. Keep the simulated old release on one module graph.
    if (previousRelease && /^\/assets\/[\w-]+\.js$/.test(pathname) && fs.existsSync('dist/public' + pathname)) {
      const source = fs.readFileSync('dist/public' + pathname, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      res.end(previousBundle(source));
      return;
    }
    if (previousRelease && pathname === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      res.end(oldWorker);
      return;
    }
    const upstream = http.request(new URL(req.url, upstreamBase), { method: req.method, headers: req.headers }, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    res.on('close', () => upstream.destroy());
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const baseURL = `http://127.0.0.1:${proxy.address().port}`;
  const executablePath = process.env.FINTRACK_CHROMIUM_EXECUTABLE;
  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ baseURL });
  const login = await context.request.post('/api/auth/login', { data: { password: process.env.APP_PASSWORD } });
  assert.equal(login.status(), 200);
  const page = await context.newPage();
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  assert.equal(await page.locator('script[type=module]').getAttribute('src'), oldEntry);
  assert.equal(await page.locator('body').getAttribute('data-previous-release'), 'loaded');
  await page.locator('[data-valuation-coverage]').filter({ hasText: 'Valuasi sebagian' }).waitFor();

  await page.locator('[data-home-trend] .wealth-trend-empty, [data-home-trend] [data-chart]').waitFor();
  previousRelease = false;
  await page.evaluate(async () => {
    const fetchFresh = window.fetch;
    const index = await fetchFresh('/', { cache: 'no-store' }).then((response) => response.text());
    // Make overlapping visibility checks finish together with the real new index.
    window.fetch = (input, options) => input === '/' && options?.cache === 'no-store'
      ? Promise.resolve(new Response(index))
      : fetchFresh(input, options);
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      window.fetch = fetchFresh;
    }
  });
  const updateButton = page.getByRole('button', { name: 'Muat ulang', exact: true });
  await updateButton.waitFor();
  assert.equal(await updateButton.count(), 1, 'overlapping version checks show one update button');
  await updateButton.click();
  await page.waitForURL((url) => url.searchParams.has('_ft_update'));
  assert.equal(await page.locator('script[type=module]').getAttribute('src'), entry);
  assert.equal(await page.locator('body').getAttribute('data-previous-release'), null);
  assert.equal(await page.evaluate(async (path) => (await fetch(path, { cache: 'no-store' })).status, oldEntry), 404);
  assert.equal(await page.evaluate(async () => {
    const response = await fetch('/api/accounts');
    if (!response.ok) throw new Error(`API responded ${response.status}`);
    return Boolean(await caches.match('/api/accounts'));
  }), false);
  console.log('PASS PWA update shows one button, reloads the new bundle and keeps API responses out of cache');

  await page.locator('[data-valuation-coverage]').filter({ hasText: 'Valuasi sebagian' }).waitFor();
  assert.ok(sseClientCount() > 0, 'home should have a live update connection');
  assert.match(await page.locator('.wealth-card .big-num').textContent(), /≈.*1\.732\.000/);
  assert.match(await page.locator('#networth-label').textContent(), /sebagian/);
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.match(await page.locator('.wealth-card .big-num').innerText(), /≈.*1\.732\.000/);
  assert.match(await page.locator('[data-live-allocation="Crypto"] .t-val').innerText(), /≈/);
  await page.goto('/#/portofolio');
  await page.locator('[data-portfolio-coverage]').filter({hasText: 'Valuasi sebagian'}).waitFor();
  assert.match(await page.locator('[data-live-total]').innerText(), /≈.*1\.632\.000/);
  await page.locator('#btn-privat').click();
  await page.locator('[data-live-total]').filter({ hasText: /^••••••$/ }).waitFor();
  assert.equal(await page.locator('[data-live-total]').innerText(), '••••••');
  await page.locator('#btn-privat').click();
  await page.locator('[data-live-total]').filter({ hasText: /≈.*1\.632\.000/ }).waitFor();
  assert.match(await page.locator('[data-live-total]').innerText(), /≈.*1\.632\.000/);
  await page.goto('/#/');
  await page.locator('[data-valuation-coverage]').filter({hasText: 'Valuasi sebagian'}).waitFor();
  await page.setViewportSize(originalViewport);

  db.exec(`INSERT INTO price_cache (symbol, price_idr, source) VALUES ('RD66', 1000, 'manual'), ('BBCA.JK', 1000, 'manual');
    INSERT INTO meta (key, value) VALUES ('wallet_hash_solana_1', 'fixture');`);
  emitLivePortfolio(getUnifiedPortfolio(db, undefined, { readOnly: true }));
  await page.locator('[data-valuation-coverage]').waitFor({ state: 'hidden' });
  assert.match(await page.locator('.wealth-card .big-num').textContent(), /1\.743\.000/);

  await page.goto('/#/portofolio');
  await page.locator('[data-position-tab=lp]').click();
  const monitor = page.getByRole('region', { name: 'Pemantauan Meteora DLMM' });
  await monitor.getByText('Di luar rentang').waitFor();
  const rangeLabel = monitor.getByText('Rentang bin', { exact: true });
  assert.equal(await rangeLabel.evaluate((label) => getComputedStyle(label).textTransform), 'none');
  assert.match(await monitor.innerText(), /TEST\/USDC.*-10 hingga 10.*11.*0\.12345/s);
  const lpSummary = page.locator('#panel-lp > .lp-section');
  const desktop = page.viewportSize();
  const summaryBox = await lpSummary.boundingBox();
  const monitorBox = await monitor.boundingBox();
  assert.ok(monitorBox.y - (summaryBox.y + summaryBox.height) >= 12, 'LP and DLMM panels need a visible gap');
  const chipStyles = () => page.locator('#panel-lp').evaluate((panel) => {
    const read = (selector) => {
      const { color, backgroundColor, borderRadius } = getComputedStyle(panel.querySelector(selector));
      return { color, backgroundColor, borderRadius };
    };
    return ['.type-chip', '.chain-badge', '.wallet-chip', '.dlmm-monitor .wallet-chip',
      '.dlmm-monitor .range-chip.in', '.dlmm-monitor .range-chip.out'].map(read);
  });
  const lightChips = await chipStyles();
  const theme = page.getByRole('switch', { name: 'Mode gelap/terang' });
  await theme.click();
  const darkChips = await chipStyles();
  await theme.click();
  assert.notDeepEqual(lightChips, darkChips);
  for (const [protocol, chain, wallet, monitorWallet, ready, outside] of [lightChips, darkChips]) {
    assert.deepEqual([chain, wallet, monitorWallet], [protocol, protocol, protocol]);
    assert.equal(ready.borderRadius, protocol.borderRadius);
    assert.equal(outside.borderRadius, protocol.borderRadius);
    assert.notEqual(ready.color, outside.color);
  }
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction((px) => matchMedia('(width: ' + px + 'px)').matches, width);
    await monitor.getByText('Di luar rentang').waitFor();
    // The breakpoint can replace the portfolio panel while Chromium measures it.
    const measuredLayout = await page.waitForFunction(() => {
      const panel = document.querySelector('#panel-lp .dlmm-monitor');
      const stats = panel?.querySelector('.dlmm-stats');
      if (!stats?.clientWidth) return null;
      const [range, active, fees] = stats.children;
      const [firstFee, secondFee] = fees.querySelectorAll('dd > span');
      const binsTogether = Math.abs(range.offsetTop - active.offsetTop) < 1;
      const feesBelow = fees.offsetTop > active.offsetTop && Math.abs(fees.offsetWidth - stats.offsetWidth) <= 1;
      const feesStacked = secondFee.offsetTop > firstFee.offsetTop;
      if (!binsTogether || !feesBelow || !feesStacked) return null;
      return {
        binsTogether, feesBelow, feesStacked,
        labelCase: getComputedStyle(range.querySelector('dt')).textTransform,
        overflowing: [panel, ...panel.querySelectorAll('.dlmm-wallet-meta, .dlmm-position, .dlmm-stats > div')]
          .some((element) => element.scrollWidth > element.clientWidth),
      };
    }, null, { timeout: 6000 });
    assert.deepEqual(await measuredLayout.jsonValue(), { binsTogether: true, feesBelow: true, feesStacked: true, labelCase: 'none', overflowing: false }, 'DLMM mobile layout at width ' + width);
  }
  await page.setViewportSize(desktop);
  await page.locator('#btn-privat').click();
  await monitor.getByText('•••', { exact: true }).waitFor();
  assert.doesNotMatch(await monitor.innerText(), /0\.12345/);

  await page.locator('[data-position-tab=assets]').click();
  const dialog = page.getByRole('dialog', { name: 'Withdraw' });
  let bankBalance = 100000;
  for (const { symbol, type, qty, remaining, fromDetail } of [
    { symbol: 'RD66', type: 'reksadana', qty: '0,25', remaining: '0.75', fromDetail: true },
    { symbol: 'BBCA.JK', type: 'saham', qty: '2', remaining: '8', fromDetail: false },
  ]) {
    if (fromDetail) {
      await page.locator(`[data-edit="${symbol}"]:visible`).click();
      await page.getByRole('dialog', { name: `Detail ${symbol}` }).getByRole('button', { name: 'Withdraw' }).click();
      await dialog.locator('#w-asset').locator(`option[value="manual:${symbol}"]`).waitFor({ state: 'attached' });
      assert.equal(await dialog.locator('#w-asset').inputValue(), `manual:${symbol}`);
    } else {
      await page.locator('#btn-withdraw').click();
      await dialog.getByLabel('Jenis aset').selectOption(type);
      await dialog.getByLabel('Aset', { exact: true }).selectOption(`manual:${symbol}`);
    }
    await dialog.getByLabel('Rekening tujuan').selectOption({ label: 'Bank uji' });
    await dialog.getByRole('button', { name: 'Withdraw' }).click();
    await dialog.getByRole('status').getByText('Isi jumlah yang dicairkan.').waitFor({ timeout: 3000 });
    await dialog.getByLabel('Jumlah yang dicairkan').fill(qty);
    await dialog.getByLabel('Rupiah bersih yang diterima').fill('10500');
    assert.equal(await dialog.getByLabel('Rupiah bersih yang diterima').inputValue(), '10.500');
    const saved = page.waitForResponse((res) => res.url().endsWith('/api/portfolio/withdrawals') && res.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Withdraw' }).click();
    assert.equal((await saved).status(), 201);
    await dialog.waitFor({ state: 'hidden' });
    bankBalance += 10500;
    assert.equal(db.prepare('SELECT balance_idr FROM accounts WHERE name = ?').get('Bank uji').balance_idr, bankBalance);
    await page.locator(`[data-edit="${symbol}"]:visible`).click();
    const detail = page.getByRole('dialog', { name: `Detail ${symbol}` });
    await detail.getByText(remaining, { exact: true }).waitFor();
    await detail.getByRole('button', { name: 'Tutup' }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/akun');
  await page.locator('#btn-add').click();
  const account = page.getByRole('dialog', { name: 'Akun Baru' });
  await account.getByLabel('Nama').fill('Bank keyboard test');
  const balance = account.getByLabel('Saldo awal (Rp)');
  await balance.fill('');
  await balance.pressSequentially('1000000');
  assert.equal(await balance.inputValue(), '1.000.000');
  await balance.press('Home');
  await balance.press('Delete');
  assert.equal(await balance.inputValue(), '0');
  await balance.press('Home');
  await balance.press('End');
  await balance.pressSequentially('1000000');
  assert.equal(await balance.inputValue(), '1.000.000');
  await account.getByRole('button', { name: 'Simpan' }).click();
  await account.waitFor({ state: 'hidden' });
  assert.equal(db.prepare("SELECT balance_idr FROM accounts WHERE name = 'Bank keyboard test'").get()?.balance_idr, 1000000);

  await page.goto('/#/portofolio');
  await page.locator('#btn-withdraw').waitFor();
  assert.equal(await page.locator('#btn-record').count(), 0);
  const addAsset = page.locator('#btn-add');
  assert.equal(await addAsset.evaluate(el => el.closest('.portfolio-actions') !== null), true);
  assert.notEqual(await addAsset.evaluate(el => getComputedStyle(el).position), 'fixed');
  const addBox = await addAsset.boundingBox();
  const portfolioSummaryBox = await page.locator('.portfolio-summary').boundingBox();
  assert.ok(addBox.y + addBox.height <= portfolioSummaryBox.y);
  const withdrawBox = await page.locator('#btn-withdraw').boundingBox();
  const privateBox = await page.locator('#btn-privat').boundingBox();
  assert.ok(Math.abs(withdrawBox.y - privateBox.y) < 2);
  // Simulate the visual viewport changes a mobile keyboard sends to the page.
  await page.evaluate(() => {
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  });
  await page.locator('[data-f="Saham"]').click();
  await page.locator('#btn-add').click();
  const add = page.getByRole('dialog', { name: 'Tambah Aset' });
  const qty = '646,92374';
  await add.getByLabel('Simbol').fill('XPL');
  await add.getByLabel('Jumlah (qty)').fill('1,2.3');
  const invalidAlert = page.waitForEvent('dialog').then(async (alert) => {
    const message = alert.message();
    await alert.dismiss();
    return message;
  });
  await add.getByRole('button', { name: 'Simpan' }).click();
  assert.match(await invalidAlert, /Gunakan koma untuk desimal/);
  await add.getByLabel('Jumlah (qty)').fill(qty);
  await add.getByLabel('Harga beli rata-rata').fill('1000000');
  assert.equal(await add.getByLabel('Harga beli rata-rata').inputValue(), '1.000.000');
  await page.locator('#a-cost').evaluate((field) => {
    window.visualViewport.height = 290;
    window.visualViewport.offsetTop = 50;
    window.visualViewport.dispatchEvent(new Event('resize'));
    field.focus({ preventScroll: true });
  });
  await page.waitForFunction(() => {
    const field = document.getElementById('a-cost');
    const box = field.getBoundingClientRect();
    const area = field.closest('.modal-scroll').getBoundingClientRect();
    const sheet = field.closest('.modal').getBoundingClientRect();
    return sheet.bottom <= 341 && box.bottom <= area.bottom && box.top >= area.top;
  });
  await page.evaluate(() => {
    window.visualViewport.height = 844;
    window.visualViewport.offsetTop = 0;
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await add.getByRole('button', { name: 'Simpan' }).click();
  const xpl = page.locator('[data-edit="XPL"]:visible');
  await xpl.waitFor();
  assert.deepEqual(db.prepare("SELECT qty, avg_buy_price_idr FROM assets WHERE symbol = 'XPL'").get(), {
    qty: qty.replace(',', '.'), avg_buy_price_idr: 1000000,
  });
  assert.match(await xpl.locator('[data-live-price]').innerText(), /—/);
  await page.reload();
  await xpl.click();
  await page.getByRole('dialog', { name: 'Detail XPL' }).getByRole('button', { name: 'Ubah aset' }).click();
  const edit = page.getByRole('dialog', { name: 'Ubah XPL' });
  assert.equal(await edit.getByLabel('Jumlah (qty)').inputValue(), qty);
  const editedQty = '0.1234567890123456789';
  await edit.getByLabel('Jumlah (qty)').fill(`1.234,${editedQty.split('.')[1]}`);
  assert.equal(await edit.getByLabel('Jumlah (qty)').inputValue(), `1.234,${editedQty.split('.')[1]}`);
  await edit.getByLabel('Jumlah (qty)').fill(editedQty);
  await edit.getByLabel('Harga/NAB sekarang manual').fill('1.234,56');
  await edit.getByRole('button', { name: 'Simpan' }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.equal(db.prepare("SELECT price_idr FROM price_cache WHERE symbol = 'XPL'").get()?.price_idr, 1234.56);
  await page.reload();
  await xpl.click();
  await page.getByRole('dialog', { name: 'Detail XPL' }).getByText(editedQty, { exact: true }).waitFor();
  console.log('Chromium passed: PWA updates, portfolio asset creation and editing, and investment withdrawals');
} finally {
  await browser?.close();
  if (proxy) await new Promise((resolve) => proxy.close(resolve));
  await app.close();
  closeDatabase();
}
