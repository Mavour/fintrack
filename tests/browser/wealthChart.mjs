import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { buildApp } from '../../dist/server/app.js';
import { closeDatabase } from '../../dist/server/db/database.js';

Object.assign(process.env, {
  NODE_ENV: 'production', APP_PASSWORD: 'chart-fixture-password',
  SESSION_SECRET: 'chart-fixture-session-secret-for-ci', DATABASE_PATH: ':memory:',
  PORTFOLIO_SNAPSHOT_PATH: '', SEED_WALLETS: '[]', LOG_LEVEL: 'silent',
});
globalThis.fetch = async () => new Response('{}', { status: 503 });
const { app, db } = await buildApp();
let browser;
try {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const store = db.prepare('INSERT OR REPLACE INTO wealth_history (day, total_wealth_idr, invest_value_idr, cash_idr) VALUES (?, ?, ?, ?)');
  store.run(today, 3250000, 2250000, 1000000);
  store.run(yesterday, 2850000, 1850000, 1000000);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  browser = await chromium.launch({ executablePath: process.env.FINTRACK_CHROMIUM_EXECUTABLE });
  const page = await browser.newPage({ baseURL: url, serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(6000);
  await page.route('**/api/dashboard?*', async route => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const data = await response.json();
    data.expense_by_category = [{ category: 'Belanja', total_idr: 220000 }, { category: 'Transport', total_idr: 80000 }];
    await route.fulfill({ response, json: data });
  });
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.matches('.expense-chart circle[stroke-dasharray]') && args[0]?.strokeDasharray != null) {
        const root = document.documentElement;
        root.dataset.donutAnimations = String(Number(root.dataset.donutAnimations ?? 0) + 1);
      }
      return animate.apply(this, args);
    };
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/#/');
  await page.getByLabel('Kode akses').fill(process.env.APP_PASSWORD);
  await page.locator('#go').click();

  const history = page.getByRole('region', { name: 'Tren kekayaan bersih' });
  const plot = history.locator('.recharts-surface');
  await plot.waitFor();
  const sidebar = page.getByRole('complementary', { name: 'Navigasi utama' });
  await sidebar.getByRole('link', { name: 'Beranda' }).waitFor();
  assert.doesNotMatch(await sidebar.textContent(), /WORKSPACE/);
  assert.match(await history.locator('.wealth-trend-value').textContent(), /3\.250\.000/);
  await plot.focus();
  await page.keyboard.press('ArrowRight');
  await history.locator('.recharts-tooltip-wrapper').getByText(/Rp/).waitFor();

  const expenses = page.locator('.expense-chart');
  const donut = expenses.locator('svg');
  await donut.waitFor();
  assert.equal(await page.locator('html').getAttribute('data-donut-animations'), null);
  await donut.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.documentElement.dataset.donutAnimations === '2');
  assert.match(await expenses.textContent(), /73%/);
  assert.match(await expenses.textContent(), /27%/);

  await page.locator('#btn-privat').click();
  await history.getByText('Grafik disembunyikan dalam mode privat').waitFor();
  assert.equal(await donut.count(), 0);
  assert.equal(await plot.count(), 0);
  assert.doesNotMatch(await history.textContent(), /3\.250\.000/);
  await page.locator('#btn-privat').click();
  await plot.waitFor();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await plot.waitFor();
  const bounds = await plot.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  assert.equal(await history.locator('.wealth-trend-plot').evaluate((el) => getComputedStyle(el.parentElement).opacity), '1');
  await donut.scrollIntoViewIfNeeded();
  assert.equal(await page.locator('html').getAttribute('data-donut-animations'), null);

  db.prepare('DELETE FROM wealth_history WHERE day <> ?').run(today);
  await page.reload();
  await history.getByText('Grafik tersedia setelah ada dua snapshot harian').waitFor();
  assert.equal(await plot.count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS wealth chart, viewport-triggered expense animation, keyboard tooltip, privacy, narrow viewport, reduced motion and empty state');
} finally {
  await browser?.close();
  await app.close();
  closeDatabase();
}
