import assert from 'node:assert/strict';
import { chromium, devices, webkit } from 'playwright-core';
import { buildApp } from '../../dist/server/app.js';
import { closeDatabase } from '../../dist/server/db/database.js';

Object.assign(process.env, {
  NODE_ENV: 'production', APP_PASSWORD: 'layout-fixture-password',
  SESSION_SECRET: 'layout-fixture-session-secret-for-ci', DATABASE_PATH: ':memory:',
  PORTFOLIO_SNAPSHOT_PATH: '', SEED_WALLETS: '[]', LOG_LEVEL: 'silent', DEBANK_ACCESS_KEY: '',
});

const { app, db } = await buildApp();
const ios = process.env.FINTRACK_PORTFOLIO_BROWSER === 'webkit';
const browserName = ios ? 'webkit' : 'chromium';
let browser;
try {
  db.exec(`INSERT INTO wallets (id, label, address, network_type) VALUES (1, 'Wallet uji', 'fixture', 'solana');
    WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 12)
      INSERT INTO assets (symbol, type, qty, avg_buy_price_idr) SELECT 'TEST' || n, 'saham', '1', '1000' FROM ids;
    INSERT INTO price_cache (symbol, price_idr, source) SELECT symbol, 2000, 'manual' FROM assets;
    INSERT INTO meta (key, value) VALUES ('wallet_hash_solana_1', 'fixture');
    INSERT INTO fx_cache (pair, rate) VALUES ('USDIDR', 16000);
    INSERT INTO lp_positions (wallet_id, pool_address, chain_id, protocol, pair, position_value_usd, unclaimed_fees_usd, pool_tvl_usd)
      VALUES (1, 'pool-1', 'solana', 'Meteora DLMM', 'SOL/USDC', 1234, 37, 987654321012.34),
        (1, 'pool-2', 'solana', 'Meteora DLMM', 'JUP/USDC', 432, 8, 54321098765.43);`);
  const baseURL = await app.listen({ port: 0, host: '127.0.0.1' });
  browser = ios ? await webkit.launch() : await chromium.launch({ executablePath: process.env.FINTRACK_CHROMIUM_EXECUTABLE });

  for (const width of [320, 375, 390, 430, 1440]) {
    const mobile = width < 900;
    const context = await browser.newContext({
      ...(ios && mobile ? devices['iPhone 13'] : {}),
      baseURL, viewport: { width, height: mobile ? 844 : 900 }, reducedMotion: 'reduce',
    });
    const login = await context.request.post('/api/auth/login', { data: { password: process.env.APP_PASSWORD } });
    assert.equal(login.status(), 200);
    const page = await context.newPage();
    await page.goto('/#/portofolio');
    const summary = page.locator('.portfolio-summary');
    await summary.waitFor();

    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.getByRole('switch', { name: 'Mode gelap/terang' }).click();
      assert.equal(await summary.evaluate((card, theme) => {
        const swatch = document.createElement('span');
        swatch.style.backgroundColor = `var(${theme === 'dark' ? '--wealth-surface' : '--logo-box'})`;
        card.append(swatch);
        const matches = getComputedStyle(card).backgroundColor === getComputedStyle(swatch).backgroundColor;
        swatch.remove();
        return matches;
      }, theme), true, `brand surface at ${width}px (${theme})`);

      const tabs = page.locator('.position-tabs');
      const heading = page.getByRole('heading', { name: 'Posisi LP', exact: true });
      await page.getByRole('tab', { name: /^LP/ }).click();
      await heading.waitFor();
      const panel = page.locator('#panel-lp');
      const overflowing = await panel.evaluate((el) => [el, ...el.querySelectorAll('div')]
        .filter((item) => !item.matches('.tbl-wrap') && item.scrollWidth > item.clientWidth)
        .map((item) => `${item.className || item.id} (${item.clientWidth}/${item.scrollWidth})`));
      assert.deepEqual(overflowing, [], `LP overflow at ${width}px (${theme})`);
      const screenshotPath = process.env.FINTRACK_PORTFOLIO_SCREENSHOTS && [390, 1440].includes(width)
        ? `screenshots/portfolio-${browserName}-${width}-${theme}` : null;

      if (mobile) {
        const cards = panel.locator('.lp-positions > .card');
        assert.equal(await cards.count(), 2);
        const [first, second] = await cards.evaluateAll((items) => items.map((el) => {
          const { top, bottom } = el.getBoundingClientRect();
          const { padding, borderRadius } = getComputedStyle(el);
          const fits = [el, ...el.querySelectorAll('.lp-value')].every((item) => item.scrollWidth <= item.clientWidth);
          return { top, bottom, padding, borderRadius, fits };
        }));
        assert.equal(second.top - first.bottom, 16);
        for (const card of [first, second]) {
          assert.equal(card.padding, '16px');
          assert.equal(card.borderRadius, '16px');
          assert.equal(card.fits, true);
        }

        // Headless WebKit does not expose a physical iPhone's bottom inset.
        await page.evaluate(() => document.documentElement.style.setProperty('--bottom-inset', '34px'));
        await page.getByRole('tab', { name: /^Aset/ }).click();
        await page.evaluate(() => window.scrollBy(0, 720));
        await page.getByRole('tab', { name: /^LP/ }).click();
        const tabBox = await tabs.boundingBox();
        assert.ok((await heading.boundingBox()).y >= tabBox.y + tabBox.height, 'LP heading clears the sticky tabs');
        if (screenshotPath) await page.screenshot({ path: `${screenshotPath}-lp.png`, scale: 'css' });
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const last = await panel.locator('.card').last().boundingBox();
        const nav = await page.locator('#bottomnav').boundingBox();
        assert.equal(nav.height, 94);
        assert.ok(last.y + last.height + 16 <= nav.y, 'Last LP card clears the bottom nav and inset');
        if (screenshotPath) await page.screenshot({ path: `${screenshotPath}-bottom.png`, scale: 'css' });
      } else {
        assert.equal(await panel.locator('tbody tr').count(), 2);
        assert.equal(await panel.locator('td:last-child').first().evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      }

      if (screenshotPath) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `${screenshotPath}.png`, fullPage: !mobile, scale: 'css' });
      }
    }
    await context.close();
  }
  console.log(`${browserName}: portfolio layout passed at 320, 375, 390, 430 and 1440px in both themes`);
} finally {
  await browser?.close();
  await app.close();
  closeDatabase();
}
