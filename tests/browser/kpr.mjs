import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { buildApp } from '../../dist/server/app.js';
import { closeDatabase } from '../../dist/server/db/database.js';
import { importKpr } from '../../scripts/import-kpr.mjs';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fintrack-kpr-test-'));
const database = path.join(folder, 'test.db'),
  input = path.join(folder, 'fixture.json');
Object.assign(process.env, {
  DATABASE_PATH: database,
  APP_PASSWORD: 'test-kpr-password',
  SESSION_SECRET: 'test-only-kpr-session-32-characters',
  SEED_WALLETS: '[]',
  PORTFOLIO_SNAPSHOT_PATH: path.join(folder, 'absent'),
  NODE_ENV: 'production',
  LOG_LEVEL: 'silent',
});
const { app, db } = await buildApp();
let browser;
try {
  const baseURL = await app.listen({ host: '127.0.0.1', port: 0 });
  for (const method of ['GET', 'PUT'])
    assert.equal((await app.inject({ url: '/api/kpr', method })).statusCode, 401);
  fs.copyFileSync('docs/kpr.example.json', input);
  db.prepare("INSERT INTO accounts (name,type,balance_idr) VALUES ('Contoh','bank',340000)").run();
  const engine = process.env.FINTRACK_KPR_BROWSER === 'webkit' ? webkit : chromium;
  browser = await engine.launch({ executablePath: engine === chromium ? process.env.FINTRACK_CHROMIUM_EXECUTABLE : undefined });
  const ctx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true });
  assert.equal(
    (await ctx.request.post('/api/auth/login', { data: { password: process.env.APP_PASSWORD } })).status(),
    200,
  );
  const dashboard = async () => (await ctx.request.get('/api/dashboard')).json();
  const before = await dashboard();
  importKpr('preview', input);
  assert.equal(db.prepare('SELECT count(*) FROM kpr_profile').pluck().get(), 0);
  importKpr('apply', input, database);
  const saved = db.prepare('SELECT * FROM kpr_profile').all();
  importKpr('apply', input, database);
  assert.equal(saved.length, 1);
  assert.deepEqual(db.prepare('SELECT * FROM kpr_profile').all(), saved);
  assert.deepEqual(await dashboard(), before);
  const page = await ctx.newPage();
  const requests = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/kpr') requests.push(r.method());
  });
  await page.goto('/');
  await page.locator('#bottomnav a[href="#/kelola"]').click();
  const link = page.getByRole('link', { name: 'KPR', exact: true });
  await link.waitFor();
  assert.equal(await page.locator("#pagehead .kpr-entry").count(),1);
  assert.equal(await page.locator("#btn-privat, #btn-record").count(),0);
  assert.equal(await page.getByText('Rumah contoh', { exact: false }).count(), 0);
  assert.deepEqual(requests, []);
  await link.click();
  await page.getByRole('heading', { name: 'Rumah contoh · Bank Contoh' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.equal(await page.locator('#sim').count(), 0);
  const controls = page.locator('.kpr-controls');
  const theme = page.getByRole('switch');
  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    for (const dark of [false, true]) {
      if (await theme.getAttribute('aria-checked') !== String(dark)) await theme.click();
      const [month, side] = await controls.evaluate(group => [...group.querySelectorAll('input, select')].map(field => {
        const { left, right, top, bottom, height } = field.getBoundingClientRect();
        const label = field.closest('label').getBoundingClientRect();
        const { boxSizing, padding } = getComputedStyle(field);
        return {
          left, right, top, bottom, height, boxSizing, padding,
          fits: left >= label.left - 0.5 && right <= label.right + 0.5 &&
            Math.abs((right - left) - label.width) < 1,
        };
      }));
      const context = `${engine.name()} ${width}px ${dark ? 'dark' : 'light'}`;
      assert.ok(month.fits && side.fits, context);
      assert.equal(month.boxSizing, 'border-box', context);
      assert.equal(side.boxSizing, 'border-box', context);
      assert.equal(month.height, 44, context);
      assert.equal(side.height, month.height, context);
      assert.equal(side.padding, month.padding, context);
      if (width < 430) assert.ok(side.top >= month.bottom + 10, context);
      else assert.ok(side.left >= month.right + 10 && Math.abs(side.top - month.top) < 1, context);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), context);
    }
  }
  await theme.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Simulasi KPR' }).click();
  await page.getByRole('heading', {name:'Simulasi KPR',exact:true}).last().waitFor();
  assert.equal(await page.locator('#profile').count(), 0);
  const assumptions = page.getByText('Asumsi bunga dan penalti', { exact: true });
  await assumptions.click();
  const fields = page.locator('#sim :is(input,select)');
  assert.equal(await fields.count(), 9);
  for (const field of await fields.all()) {
    assert.equal(await field.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const group = el.closest('fieldset').getBoundingClientRect();
      return box.width > 0 && box.left >= group.left && box.right <= group.right;
    }), true);
  }
  await assumptions.click();
  await page.locator('#sim [name="budget"]').fill('5000000');
  assert.equal(await page.locator('#btn-record, #btn-privat').count(), 0);
  const extra = page.locator('#sim [name="extra"]');
  await extra.focus();
  await extra.press('End');
  await extra.pressSequentially('250000');
  assert.equal(await extra.inputValue(), '250.000');
  await page.getByRole('button', { name: 'Bandingkan' }).click();
  await page.getByText('Dengan ekstra', { exact: true }).waitFor();
  const refresh = page.waitForResponse(r => new URL(r.url()).pathname === '/api/prices');
  await page.evaluate(() => document.dispatchEvent(new Event('api:retry')));
  await refresh;
  assert.equal(await page.locator('#sim [name="budget"]').inputValue(), '5.000.000');
  assert.equal(await page.getByText('Dengan ekstra',{exact:true}).isVisible(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
  await page.getByRole('link', {name: 'Kembali ke ringkasan KPR',exact:false}).click();
  const shots = process.env.FINTRACK_LP_SCREENSHOTS;
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await page.locator('.kpr-balance').waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(shots, 'kpr-' + engine.name() + '.png') });
  }
  await page.getByRole('link', { name: 'Kembali ke Kelola', exact: false }).click();
  await link.waitFor();
  assert.equal(await page.locator('[data-kpr]').count(), 0);
  assert.deepEqual(requests, ['GET','GET','GET']);
  await page.locator('#bottomnav a[href="#/akun"]').click();
  const walletCard = page.locator('.accounts-list-card + .accounts-wallet-card');
  await walletCard.waitFor();
  assert.ok(await walletCard.evaluate((el) =>
    el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom >= 12));
  assert.deepEqual(await dashboard(), before);
  console.log(
    `Passed ${engine.name()}: KPR controls at 320/375/390/430px in both themes, importer, auth, navigation and read-only simulation.`,
  );
} finally {
  await browser?.close();
  await app.close();
  closeDatabase();
  fs.rmSync(folder, { recursive: true, force: true });
}
