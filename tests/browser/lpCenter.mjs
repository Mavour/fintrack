import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, devices, webkit } from 'playwright-core';
import { buildApp } from '../../dist/server/app.js';
import { closeDatabase } from '../../dist/server/db/database.js';

Object.assign(process.env, {
  NODE_ENV: 'production', APP_PASSWORD: 'lp-center-fixture-password',
  SESSION_SECRET: 'lp-center-fixture-session-secret', DATABASE_PATH: ':memory:',
  PORTFOLIO_SNAPSHOT_PATH: '', SEED_WALLETS: '[]', LOG_LEVEL: 'silent', DEBANK_ACCESS_KEY: '',
});
const wallet = '89moUGVa1p3Z5UnpvmHdspag8e3MFqytXDUDLmrBVkS7';
const pool = '5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6';
const order = 'AvDTqaEsdCp8iHfHVzkYpEeFHwn44wma14FRAdEm4h5E';
const fixtureDate = Date.now() / 1000;
const mobileEngine = process.env.FINTRACK_LP_BROWSER === 'webkit';
const screenshotDir = process.env.FINTRACK_LP_SCREENSHOTS;
const expectValue = async (field, value) => assert.equal(await field.inputValue(), value);
const { app, db } = await buildApp();
let browser;
try {
  db.prepare("INSERT INTO wallets (label,address,network_type) VALUES ('Wallet uji',?,'solana')").run(wallet);
  const baseURL = await app.listen({ port: 0, host: '127.0.0.1' });
  browser = mobileEngine ? await webkit.launch() : await chromium.launch({ executablePath: process.env.FINTRACK_CHROMIUM_EXECUTABLE });
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

  for (const width of [320, 375, 390, 430, 1440]) {
    const context = await browser.newContext({
      ...(mobileEngine && width < 900 ? devices['iPhone 13'] : {}),
      viewport: { width, height: 844 }, baseURL, reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    assert.equal((await context.request.post('/api/auth/login', { data: { password: process.env.APP_PASSWORD } })).status(), 200);
    let page2Read = false;
    await context.route('**/api/lp-center?*', async route => {
      const query = new URL(route.request().url()).searchParams;
      const resource = query.get('resource');
      const closed = query.get('status') === 'closed';
      const pro = query.get('protocol') === 'dlmm-pro';
      const detail = query.has('pool');
      const tx = 'fixture-opening-tx';
      let value;
      if (resource === 'balances') value = { balance_usd: 105, dlmm: { balance_usd: 80, unclaimed_fee_usd: 3 }, limit_orders: { balance_usd: 25, bonus_usd: 2 } };
      else if (resource === 'performance') value = { pnl_usd: 15, dlmm: { realized_pnl_usd: 10, unrealized_pnl_usd: 5, total_deposit_usd: 125 } };
      else if (resource === 'closed-stats') value = { complete: true, usd: { wins: 1, closed: 2 } };
      else if (resource === 'chart') value = { data_points: [3, 10].map(value => ({ cumulative_pnl_usd: value, dlmm: { cumulative_pnl_usd: value } })) };
      else if (resource === 'calendar') value = { data_points: [{ date_time: `${query.get('month')}-01T00:00:00+08:00`, pnl_usd: 1, dlmm: { pnl_usd: 1 } }] };
      else if (resource === 'range') value = [];
      else if (resource === 'positions') value = pro ? { data: [], pages: 0 }
        : detail ? { hasNext: false, positions: [{ positionAddress: order, createdAt: fixtureDate - 100000,
          minPrice: 1, maxPrice: 16, poolActivePrice: 2, unrealizedPnl: { balances: 80 }, pnlUsd: 5 }] }
          : { hasNext: false, pools: closed ? [] : [{ poolAddress: pool, tokenX: 'SOL', tokenY: 'USDC', openPositionCount: 1, pnl: 5 }] };
      else if (resource === 'orders') {
        if (query.get('page') === '2') page2Read = true;
        value = pro ? { data: [], pages: 0 } : detail ? { pages: 1, data: [{
          limit_order_address: order, opened_at_signature: tx, is_ask_side: false, filled_pct: closed ? 0 : 100,
          input_token: 'USDC', output_token: 'SOL', input_amount: 25, total_unfilled_amount: 0,
          lower_pool_price: 85, upper_pool_price: 87, last_closed_at: closed ? fixtureDate : null,
          opened_at: fixtureDate - 86400, realized_pnl_usd: 0,
        }] } : { data: query.get('page') === '2' ? [] : [{ pool: { pool_address: pool, pair_name: 'SOL-USDC' }, total_orders: 1 }], pages: 2 };
      }
      await route.fulfill({ json: { state: 'ready', at: new Date().toISOString(), value } });
    });
    const sampleTime = Math.floor(fixtureDate / 3600) * 3600;
    const market = { address: pool, name: 'IMAGINE-SOL', product: 'dlmm', baseMint: order,
      quoteMint: 'So11111111111111111111111111111111111111112', marketCapUsd: 1790000, activeLiquidityUsd: 101710, holderCount: 3242 };
    const trend = { direction: 'bullish', validSupport: true, fresh: true, price: 0.0000319746,
      support: 0.000029867, distancePct: (0.000029867 / 0.0000319746 - 1) * 100, priceObservedAt: sampleTime, confirmedAt: sampleTime };
    let olderReads = 0;
    let stale = false;
    const screens = [];
    await context.route('**/api/lp-screening**', route => {
      const url = new URL(route.request().url());
      const timeframe = url.searchParams.get('timeframe') ?? '1h';
      const step = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 }[timeframe];
      const length = 230;
      const candles = Array.from({ length }, (_, i) => {
        const close = 0.000030 + 0.000002 * Math.cos(i / 4) + i * 0.00000002;
        const open = close + (i % 3 ? -1 : 1) * 0.0000004;
        return { time: sampleTime - (length - i) * step, open, high: Math.max(open, close) + 0.0000003,
          low: Math.min(open, close) - 0.0000003, close, volumeUsd: 100 + (80 * i % 371) };
      });
      let value = { pool: market, scanner: trend, trends: { '1h': trend }, priceUsd: 0.00190177, poolChange24hPct: -15.65,
        candles: { data: candles }, indicator: { atrLength: 10, multiplier: 3,
          data: candles.map(({ time }, i) => ({ time, direction: 'bullish', support: 0.000025 + Math.floor(i / 10) * 0.0000004,
            warmedUp: true, segment: 1 })) } };
      const whales = { status: 'ok', favourite: 1, observed: 1, total: 1, observedAt: sampleTime,
        positions: [{ wallet, favourite: true, observed: true, openedAt: sampleTime, currentValueSol: 4, inRange: true, status: 'active' }] };
      const fees = { token: { status: 'unsupported', unit: 'SOL', scope: 'token_gmgn_total_fees' }, pool: {
        usd: { status: 'ok', unit: 'USD', value: 1800, period: '24h', source: 'meteora_product_pools' },
        sol: { status: 'ok', unit: 'SOL', value: 31, period: '24h', source: 'meteora_product_pools', equivalent: true },
      } };
      if (url.pathname.endsWith('/capabilities')) value = {
        ranges: ['marketCapUsd', 'tokenTotalFeesSol', 'poolFeesSol', 'poolFeesUsd'], unavailable: ['tokenTotalFeesSol'],
        flags: [], quote: ['SOL'], product: ['dlmm'], feePeriods: ['24h'],
        presets: { dlmm: ['semua', 'low-cap', 'custom'], 'limit-order': ['semua', 'custom'] },
      };
      if (url.pathname.endsWith('/health')) value = { healthy: true, whaleRadar: { status: 'ok' } };
      if (url.pathname.endsWith('/whales')) value = { whales };
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        const dlmm = url.pathname.endsWith('/dlmm');
        const newToken = { ...market, name: 'NEW-SOL' };
        const item = { pool: dlmm ? newToken : market, scanner: dlmm ? null : trend, fees,
          metrics: { marketCapUsd: 1790000, volumeUsd_1h: 2000, holderCount: 3800, tokenAgeSec: 120 }, whales };
        screens.push({ dlmm, ...body });
        value = { asOf: Math.floor(Date.now() / 1000), total: 1, data: [body.view === 'whales' ?
          { ...item, pool: { ...market, address: order, name: 'OUTSIDE-SOL' }, matches: false, excludedBy: ['lane'] } : item] };
      }
      if (url.pathname.includes('/dlmm/') && url.pathname.endsWith('/summary')) {
        value = { ...value, scanner: null, fees, candles: { data: candles.slice(-2) }, indicator: {} };
      }
      if (url.pathname === '/api/lp-screening') value = { asOf: sampleTime, total: 1, nearTotal: 1, data: [{ pool: market, scanner: trend }] };
      if (url.searchParams.has('before')) {
        value.candles = { data: candles.map(bar => ({ ...bar, time: bar.time - length * step })) };
        olderReads++;
      } else if (value.candles && !url.pathname.includes('/dlmm/')) value.candles.nextBefore = candles[0].time;
      if (url.pathname.endsWith('/activity')) value = { pool: { '1h': { volumeUsd: 2220, uniqueTraders: 20 } },
        token: { '1h': { volumeUsd: 5500, buyVolumeUsd: 3000, sellVolumeUsd: 2500, buyCount: 20, sellCount: 32 } }, tokenOrganicScore: 56.83 };
      if (url.pathname.endsWith('/holders')) value = { holderCount: 3242, security: { mintAuthorityDisabled: true } };
      return route.fulfill({ json: { state: stale && route.request().method() === 'POST' ? 'stale' : 'live', value } });
    });
    const page = await context.newPage();
    page.on('pageerror', error => console.error(error.message));
    await page.goto('/#/portofolio');
    await page.getByRole('tab', { name: /^LP/ }).click();
    await page.getByRole('link', { name: 'Buka LP Center' }).click();
    const nav = page.getByRole('navigation', { name: 'Navigasi LP Center' });
    await nav.waitFor();
    assert.equal(await page.locator('#bottomnav:visible, #sidebar:visible').count(), 0);
    await page.getByText('SOL/USDC', { exact: true }).click();
    const range = page.locator('.lp-center .dlmm-range-track').first();
    await range.waitFor();
    const track = await range.evaluate(el => {
      const fill = el.querySelector('.dlmm-range-fill');
      const marker = el.querySelector('.dlmm-range-marker');
      const style = getComputedStyle(fill);
      return { fill: style.backgroundColor, dot: getComputedStyle(fill, '::before').backgroundColor,
        endDot: getComputedStyle(fill, '::after').backgroundColor, width: fill.getBoundingClientRect().width,
        marker: marker.getBoundingClientRect().width, markerColor: getComputedStyle(marker).backgroundColor };
    });
    assert.equal(track.fill, track.dot);
    assert.equal(track.fill, track.endDot);
    assert.notEqual(track.fill, track.markerColor);
    assert.ok(track.width > track.marker * 10);
    await page.getByRole('button', { name: 'Kalender PnL' }).click();
    await page.getByLabel('Kalender PnL WITA').waitFor();
    await page.getByRole('button', { name: 'Sembunyikan saldo' }).click();
    await page.locator('.lp-center-hero .big-num').filter({ hasText: '••••' }).waitFor();
    assert.equal(await page.locator('.lp-center-hero .big-num').innerText(), '••••');
    await page.getByRole('button', { name: 'Sembunyikan saldo' }).click();
    await page.getByRole('button', { name: 'Kalender PnL' }).click();
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.getByRole('button', { name: 'Mode gelap/terang' }).click();
      const layout = await page.evaluate(() => {
        const nav = document.querySelector('.lp-center-nav');
        const body = document.querySelector('.lp-center-body');
        const max = document.documentElement.scrollHeight;
        window.scrollTo(0, max);
        return { scroll: document.documentElement.scrollWidth, viewport: innerWidth,
          contentBottom: body.getBoundingClientRect().bottom, navTop: nav.getBoundingClientRect().top };
      });
      assert.ok(await page.locator('.lp-center-header').evaluate(el => el.getBoundingClientRect().top >= -1));
      assert.ok(layout.scroll <= layout.viewport, `overflow ${width}px (${theme})`);
      assert.ok(layout.contentBottom <= layout.navTop + 1, `content obscured ${width}px (${theme})`);
      if (screenshotDir && [390, 1440].includes(width)) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(screenshotDir, `lp-${mobileEngine ? 'webkit' : 'chromium'}-${width}-${theme}.png`), fullPage: true });
      }
    }
    if (screenshotDir && width === 390) {
      await page.screenshot({ path: path.join(screenshotDir, 'header-scroll-' + (mobileEngine ? 'webkit' : 'chromium') + '.png') });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByRole('button', { name: 'Notifikasi', exact: true }).click();
      await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
      await page.getByText('Target PnL', { exact: true }).waitFor();
      await page.screenshot({ path: path.join(screenshotDir, 'settings-' + (mobileEngine ? 'webkit' : 'chromium') + '.png') });
      await page.getByRole('dialog').getByRole('button', { name: 'Tutup', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    }
    await nav.getByRole('button', { name: 'Limit Order' }).click();
    await page.getByText('SOL-USDC', { exact: true }).click();
    await page.getByText('Terisi · menunggu penarikan', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Muat berikutnya' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-more]'));
    assert.ok(page2Read);
    await page.getByRole('button', { name: 'Ditutup', exact: true }).click();
    await page.getByText('SOL-USDC', { exact: true }).click();
    await page.getByText('Dibatalkan', { exact: true }).waitFor();
    if (screenshotDir && width === 390) {
      await page.getByText('Dibatalkan', { exact: true }).click();
      await page.screenshot({ path: path.join(screenshotDir, `lp-orders-${mobileEngine ? 'webkit' : 'chromium'}-390.png`), fullPage: true });
    }
    await nav.getByRole('button', { name: 'Screening' }).click();
    await page.getByText('1 pool memenuhi filter', { exact: true }).waitFor();
    const early = page.getByRole('button', { name: /NEW-SOL/ });
    await page.getByRole('button', { name: 'Baru', exact: true }).click();
    await early.waitFor();
    assert.equal(screens.findLast(item => item.view === 'results').config.lane, 'early');
    assert.equal(screens.findLast(item => item.view === 'results').config.timeframe, undefined);
    await early.click();
    await page.getByRole('dialog').locator('[data-signal]').getByText('N/A', { exact: true }).waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Tutup', exact: true }).click();
    await page.locator('[data-results]').getByRole('button', { name: /Favourite Whale/ }).click();
    await page.getByRole('dialog').getByText(/1 wallet unik/).waitFor();
    await page.getByRole('dialog').getByText('Favourite / Observed', { exact: true }).waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Tutup', exact: true }).click();
    await page.getByText(/Di luar filter · Kategori discovery/).waitFor();
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    const filter = page.getByRole('dialog', { name: 'Filter DLMM' });
    await filter.getByRole('button', { name: 'Token', exact: true }).click();
    const cap = filter.getByRole('textbox', { name: 'Market cap Maks', exact: true });
    await cap.pressSequentially('3000000');
    await expectValue(cap, '3.000.000');
    await cap.press('ArrowLeft');
    await cap.press('Backspace');
    await expectValue(cap, '300.000');
    await cap.fill('3000000');
    assert.ok(await filter.getByRole('textbox', { name: 'Total Fees Min', exact: true }).isDisabled());
    if (screenshotDir && [320, 390, 1440].includes(width)) {
      await page.screenshot({ path: path.join(screenshotDir, `filter-${width}-dark.png`) });
    }
    await filter.getByRole('button', { name: 'Pool & Farming' }).click();
    const feeInput = filter.locator('[data-metric="poolFeesSol"] input').first();
    await feeInput.fill('0');
    await expectValue(feeInput, '0');
    await feeInput.press('Backspace');
    await expectValue(feeInput, '');
    await feeInput.fill('1017.6829');
    await expectValue(feeInput, '1.017,6829');
    await feeInput.fill('30');
    await filter.getByRole('button', { name: 'Terapkan' }).click();
    await early.waitFor();
    let screen = screens.findLast(item => item.view === 'results');
    assert.equal(screen.config.ranges.marketCapUsd.max, 3000000);
    assert.equal(screen.config.ranges.poolFeesSol.min, 30);
    await page.locator('[data-mode="limit-order"]').click();
    const row = page.getByRole('button', { name: /IMAGINE-SOL/ });
    await row.waitFor();
    screen = screens.findLast(item => item.view === 'results');
    assert.equal(screen.dlmm, false);
    assert.equal(screen.config.ranges, undefined);
    await page.locator('[data-frame]').selectOption('4h');
    await row.waitFor();
    await page.locator('[data-mode="dlmm"]').click();
    await early.waitFor();
    await page.getByRole('button', { name: 'Filter (2)', exact: true }).waitFor();
    assert.equal(screens.findLast(item => item.view === 'results').config.ranges.marketCapUsd.max, 3000000);
    if (screenshotDir) for (const theme of ['dark', 'light']) {
      await page.evaluate(mode => document.documentElement.dataset.theme = mode, theme);
      await page.screenshot({ path: path.join(screenshotDir, `discovery-${width}-${theme}.png`) });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    stale = true;
    await page.getByRole('button', { name: /Live|Cache/ }).first().click();
    await page.getByText(/Data terakhir · Status aktif/).waitFor();
    stale = false;
    if (width === 390) {
      await page.reload();
      const screening = page.getByRole('navigation', { name: 'Navigasi LP Center' }).getByRole('button', { name: 'Screening' });
      await screening.click();
      await early.waitFor();
      await page.getByRole('button', { name: 'Filter (2)', exact: true }).waitFor();
    }
    await page.locator('[data-mode="limit-order"]').click();
    assert.equal(await page.locator('[data-frame]').inputValue(), '4h');
    await row.click();
    let detail = page.getByRole('dialog');
    await detail.getByText('0,0000319746', { exact: false }).waitFor();
    await detail.getByText('-15,65% · 24j', { exact: true }).waitFor();
    await detail.getByText(/-6,59% ke support/).waitFor();
    const chart = detail.locator('[data-candle-surface]');
    assert.ok(await chart.locator('canvas').count() > 0);
    if (screenshotDir && width === 390) {
      await detail.locator('.modal-scroll').evaluate(el => { el.scrollTop = 0; });
      await page.screenshot({ path: path.join(screenshotDir, 'chart-' + (mobileEngine ? 'webkit' : 'chromium') + '.png') });
    }
    olderReads = 0;
    const older = page.waitForResponse(response => new URL(response.url()).searchParams.has('before'), { timeout: 10_000 });
    await chart.focus();
    for (let i = 0; i < 25 && !olderReads; i++) {
      await page.keyboard.press('ArrowLeft');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    await older.catch(error => { throw new Error('History did not load at ' + width + 'px', { cause: error }); });
    assert.ok(olderReads > 0);
    await chart.press('+');
    await detail.getByRole('button', { name: 'Layar penuh' }).click();
    assert.ok(await detail.evaluate(el => el.classList.contains('scan-fullscreen')));
    await detail.getByRole('button', { name: 'Layar penuh' }).click();
    await detail.getByRole('button', { name: 'Pengaturan chart' }).click();
    const volume = detail.getByRole('checkbox', { name: 'Volume' });
    assert.ok(await volume.evaluate(input => input.offsetHeight <= 20 && input.closest('label').offsetHeight >= 44));
    const screenCount = screens.length;
    await volume.uncheck();
    await detail.getByRole('checkbox', { name: 'Log' }).check();
    await detail.locator('[data-chart-price]').selectOption('USD');
    await detail.getByText('OHLCV historis dalam USD tidak tersedia.').waitFor();
    await detail.locator('[data-chart-price]').selectOption('SOL');
    assert.equal(screens.length, screenCount);
    if (screenshotDir && width === 390) {
      await detail.locator('.modal-scroll').evaluate(el => { el.scrollTop = 0; });
      await page.screenshot({ path: path.join(screenshotDir, 'chart-settings-390.png') });
    }
    await detail.getByRole('button', { name: 'Pengaturan chart' }).click();
    await detail.getByRole('button', { name: 'Token · Jupiter' }).click();
    await detail.getByText('20 beli', { exact: true }).waitFor();
    assert.equal(await detail.locator('.scan-split').count(), 1);
    assert.ok(await detail.evaluate(el => el.querySelector('.modal').scrollWidth <= el.clientWidth + 1));
    if (screenshotDir && width === 390) {
      await page.screenshot({ path: path.join(screenshotDir, `screening-detail-${mobileEngine ? 'webkit' : 'chromium'}-390.png`) });
    }
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
    assert.ok(await row.evaluate(el => document.activeElement === el));
    if (screenshotDir && width === 390) {
      await page.screenshot({ path: path.join(screenshotDir, `screening-list-${mobileEngine ? 'webkit' : 'chromium'}-390.png`) });
    }
    await row.click();
    detail = page.getByRole('dialog');
    await detail.getByRole('button', { name: 'Tutup', exact: true }).click();
    await detail.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Notifikasi', exact: true }).click();
    await page.getByText(/Worker belum aktif/).waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Tutup', exact: true }).click();
    await page.getByRole('link', { name: 'Kembali ke Portofolio' }).click();
    await page.getByRole('tab', { name: /^LP/ }).waitFor();
    assert.equal(await page.locator(width < 900 ? '#bottomnav a' : '#sidebar nav a').count(), 5);
    await context.close();
  }
  console.log(`LP Center validated at 320/375/390/430/1440px on ${mobileEngine ? 'WebKit' : 'Chromium'}`);
} finally {
  await browser?.close();
  await app.close();
  closeDatabase();
}
