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
const liveWar = '2EaPabotUYRjovx147aeG4ogmBBPtXo3jPs5A6zwW2yC';
// Meteora DLMM Classic, 2 January 2027, 12:05–12:25 WITA.
const liveWar5m = [
  [1798862700, .00000894682261867, .00000894682261867, .00000445833462957, .000005717510973454, 67532.71831448546],
  [1798863000, .000006191245097107, .000006191245097107, .000003917371894044, .00000445833462957, 32563.022739115502],
  [1798863300, .00000445833462957, .000005332825712927, .000004414192702545, .000005280025458343, 16160.059132201768],
  [1798863600, .000005175988097582, .000005227747978558, .000003653803492577, .000003802162566128, 10700.418251679735],
  [1798863900, .000003802162566128, .000006507060819692, .000003802162566128, .000006191245097107, 24044.764721351952],
].map(([time, open, high, low, close, volumeUsd]) => ({ time, open, high, low, close, volumeUsd }));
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
    const legacyScreens = [];
    await context.addInitScript(() => {
      localStorage.setItem('fintrack-screening-filters', 'timeframe=15m&sort=volume&nearPct=4&quote=SOL');
    });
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
        sol: { status: 'ok', unit: 'SOL', value: 139.21, period: '24h', source: 'meteora_product_pools', equivalent: true },
      } };
      if (url.pathname.endsWith('/capabilities')) value = {
        ranges: ['tokenAgeSec', 'tokenLiquidityUsd', 'marketCapUsd', 'fdvUsd', 'tokenTotalFeesSol', 'poolFeesSol', 'poolFeesUsd',
          'tokenVolumeUsd_1h', 'tokenSwapCount_1h', 'poolVolumeUsd_1h', 'poolSwapCount_1h'], unavailable: ['tokenTotalFeesSol'],
        trendingWindows: ['5m', '1h', '24h'],
        flags: [], quote: ['SOL'], product: ['dlmm'], feePeriods: ['24h'],
        presets: { dlmm: ['semua', 'low-cap', 'custom'], 'limit-order': ['semua', 'custom'] },
      };
      if (url.pathname.endsWith('/health')) value = { healthy: true, whaleRadar: { status: 'ok' } };
      if (url.pathname.endsWith('/whales')) value = { whales };
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        const dlmm = url.pathname.endsWith('/dlmm');
        const newToken = { ...market, address: liveWar, name: 'LiveWar-SOL', tokenChange24hPct: 18646.81 };
        const item = { pool: dlmm ? newToken : market, scanner: dlmm ? null : trend, fees,
          metrics: { marketCapUsd: 1790000, poolVolumeUsd_1h: 2000, poolSwapCount_1h: 6, tokenVolumeUsd_1h: 9000,
            tokenSwapCount_1h: 120, tokenPriceChangePct_1h: 8.2, tokenPriceChangePct_5m: -2.5,
            tokenPriceChangePct_24h: 18646.81, holderCount: 3800, tokenAgeSec: 7200 }, whales };
        screens.push({ dlmm, ...body });
        const min = body.config.ranges?.poolFeesSol?.min;
        const matched = min === undefined || item.fees.pool.sol.value >= min;
        const unsupported = body.config.lane === 'trending' && body.config.activityWindow === '6h';
        const outside = { ...item, pool: { ...market, address: order, name: 'OUTSIDE-SOL' }, matches: false,
          outsideCatalog: true, excludedBy: ['lane'] };
        const data = body.view === 'whales' ? [outside] : body.view === 'watchlist' ? [item, outside,
          { pool: { address: wallet }, pendingWatch: true, metrics: {} }] :
          matched && !unsupported ? [item] : [];
        value = { asOf: Math.floor(Date.now() / 1000), total: data.length, data,
          trending: body.config.lane === 'trending' ? { supported: !unsupported } : null };
      }
      if (url.pathname.includes('/dlmm/') && url.pathname.endsWith('/summary')) {
        value = { ...value, pool: { ...market, address: liveWar, name: 'LiveWar-SOL', tokenChange24hPct: 18646.81 },
          scanner: { price: .000003956545613, priceFresh: false, priceObservedAt: 1798863900 },
          priceUsd: .0003473804868, usdSource: 'Indeks token', poolChange24hPct: null, fees,
          candles: { data: timeframe === '5m' ? liveWar5m : candles.slice(-4), status: 'ok' },
          indicator: { atrLength: 10, multiplier: 3, source: 'on_demand_closed_candles', status: 'insufficient_data' } };
      }
      if (url.pathname === '/api/lp-screening') {
        legacyScreens.push(Object.fromEntries(url.searchParams));
        value = { asOf: sampleTime, total: 1, nearTotal: 1, data: [{ pool: market, scanner: { ...trend, distancePct: -.001 } }] };
      }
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
    const early = page.locator('[data-results]').getByRole('button', { name: /LiveWar-SOL/ });
    await early.getByText('+8,2%', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Trending', exact: true }).click();
    await early.waitFor();
    assert.equal(screens.findLast(item => item.view === 'results').config.sort, 'windowVolume');
    if (screenshotDir && width === 390) await page.screenshot({ path: path.join(screenshotDir, 'dlmm-trending-390.png') });
    await page.getByRole('combobox', { name: 'Periode volume' }).selectOption('5m');
    await early.getByText('-2,5%', { exact: true }).waitFor();
    assert.equal(screens.findLast(item => item.view === 'results').config.activityWindow, '5m');
    await page.getByRole('combobox', { name: 'Urutkan', exact: true }).selectOption('feeTvl24hPct');
    await early.waitFor();
    assert.equal(screens.findLast(item => item.view === 'results').config.sort, 'feeTvl24hPct');
    await page.getByRole('combobox', { name: 'Periode volume' }).selectOption('6h');
    await page.getByText('Ranking Trending 6h belum tersedia.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Watchlist', exact: true }).click();
    const watchlist = page.locator('[data-results]');
    await watchlist.getByRole('button', { name: /OUTSIDE-SOL/ }).waitFor();
    await watchlist.getByText('Di luar filter', { exact: true }).waitFor();
    await watchlist.getByText('Tersimpan · Menunggu sinkron', { exact: true }).waitFor();
    assert.equal(await watchlist.locator('[data-pool]').count(), 3);
    assert.equal(await early.getByText('N/A', { exact: true }).count(), 1);
    assert.equal(screens.findLast(item => item.view === 'watchlist').config.lane, 'all');
    if (screenshotDir && width === 390) await page.screenshot({ path: path.join(screenshotDir, 'dlmm-watchlist-390.png') });
    await page.getByRole('combobox', { name: 'Periode volume' }).selectOption('1h');
    await page.getByRole('button', { name: 'Baru', exact: true }).click();
    await early.waitFor();
    assert.equal(screens.findLast(item => item.view === 'results').config.lane, 'early');
    assert.equal(screens.findLast(item => item.view === 'results').config.timeframe, undefined);
    await early.click();
    const sparse = page.getByRole('dialog');
    await sparse.locator('[data-signal]').getByText(/Riwayat belum cukup/).waitFor();
    await sparse.getByRole('button', { name: '5m', exact: true }).first().click();
    await sparse.getByText('0,000006191245097107', { exact: false }).waitFor();
    await sparse.getByText(/Tertunda · Close candle/).waitFor();
    const sparseChart = sparse.locator('[data-candle-surface]');
    await page.waitForFunction(() => {
      const surface = document.querySelector('[data-candle-surface]');
      const plot = surface?.querySelector('tr:first-child td:nth-child(2)');
      return plot && plot.getBoundingClientRect().width > surface.getBoundingClientRect().width * .62;
    });
    const sparseRect = await sparseChart.boundingBox();
    assert.ok(sparseRect?.height > 200);
    const sparseHeader = await sparse.locator('.modal-header').boundingBox();
    assert.ok(sparseHeader && sparseHeader.y >= 0);
    if (screenshotDir) for (const theme of ['dark', 'light']) {
      await page.evaluate(mode => document.documentElement.dataset.theme = mode, theme);
      await sparse.locator('.modal-scroll').evaluate(el => { el.scrollTop = 0; });
      await page.screenshot({ path: path.join(screenshotDir, `livewar-5m-${width}-${theme}.png`) });
    }
    await sparse.getByRole('button', { name: 'Layar penuh' }).click();
    assert.ok(await sparse.evaluate(el => el.classList.contains('scan-fullscreen')));
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, `livewar-fullscreen-${width}.png`) });
    await sparse.getByRole('button', { name: 'Tutup', exact: true }).click();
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
    await cap.evaluate(input => {
      input.value = '3.000.000';
      input.setSelectionRange(input.value.length, input.value.length);
      input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
    });
    await expectValue(cap, '3.000.000');
    assert.ok(await filter.getByRole('textbox', { name: 'Total Fees token Min', exact: true }).isDisabled());
    await filter.getByRole('textbox', { name: 'Volume token 1h Min', exact: true }).fill('4000');
    assert.equal(await filter.getByRole('textbox', { name: 'Volume pool 1h Min', exact: true }).isVisible(), false);
    const ageUnit = filter.getByRole('combobox', { name: /Satuan umur token/i });
    await ageUnit.selectOption('3600');
    await filter.getByRole('textbox', { name: 'Umur token Min' }).fill('1,5');
    const fields = await filter.locator('[data-metric="marketCapUsd"]').evaluate(el => {
      const bounds = [...el.querySelectorAll('input')].map(node => node.getBoundingClientRect());
      const legend = el.querySelector('legend').getBoundingClientRect();
      return { labelBottom: legend.bottom, labelLeft: legend.left, first: bounds[0].toJSON(), second: bounds[1].toJSON() };
    });
    assert.ok(fields.first.y >= fields.labelBottom && Math.abs(fields.first.x - fields.labelLeft) < 2);
    assert.ok(Math.abs(fields.first.width - fields.second.width) < 2 && Math.abs(fields.first.y - fields.second.y) < 2);
    if (screenshotDir) for (const theme of ['dark', 'light']) {
      await page.evaluate(mode => document.documentElement.dataset.theme = mode, theme);
      await page.screenshot({ path: path.join(screenshotDir, `dlmm-filter-${width}-${theme}.png`) });
    }
    if (width < 900) {
      await cap.focus();
      await page.setViewportSize({ width, height: 470 });
      await page.waitForFunction(() => {
        const apply = document.querySelector('dialog[open] .scan-filter-footer [data-apply]');
        const rect = apply?.getBoundingClientRect();
        return rect && rect.top >= 0 && rect.bottom <= innerHeight;
      });
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, `dlmm-filter-reduced-viewport-${width}.png`) });
      await page.setViewportSize({ width, height: 844 });
    }
    await filter.getByRole('button', { name: 'Pool & Farming' }).click();
    await filter.getByRole('textbox', { name: 'Volume pool 1h Min', exact: true }).fill('1000');
    assert.equal(await filter.getByRole('textbox', { name: 'Volume token 1h Min', exact: true }).isVisible(), false);
    const feeInput = filter.locator('[data-metric="poolFeesSol"] input').first();
    await feeInput.fill('0');
    await expectValue(feeInput, '0');
    await feeInput.press('Backspace');
    await expectValue(feeInput, '');
    await feeInput.fill('1017.6829');
    await expectValue(feeInput, '1.017,6829');
    await feeInput.fill('30,5');
    await expectValue(feeInput, '30,5');
    const feeMax = filter.locator('[data-metric="poolFeesSol"] input').last();
    await feeMax.fill('29,99');
    const screensBeforeInvalid = screens.length;
    await filter.getByRole('button', { name: 'Terapkan' }).click();
    await filter.getByRole('status').getByText(/Min harus ≤ maks/).waitFor();
    assert.equal(screens.length, screensBeforeInvalid);
    await feeMax.fill('');
    await feeInput.fill('30');
    if (screenshotDir && width === 390) {
      await filter.locator('[data-metric="poolFeesSol"]').evaluate(el => {
        const scroll = el.closest('.modal-scroll');
        const rect = el.getBoundingClientRect();
        scroll.scrollTop += rect.top - scroll.getBoundingClientRect().top - (scroll.clientHeight - rect.height) / 2;
      });
      await page.screenshot({ path: path.join(screenshotDir, 'dlmm-pool-fee-390.png') });
    }
    await filter.getByRole('button', { name: 'Terapkan' }).click();
    await early.waitFor();
    let screen = screens.findLast(item => item.view === 'results');
    assert.equal(screen.config.ranges.marketCapUsd.max, 3000000);
    assert.equal(screen.config.ranges.poolFeesSol.min, 30);
    assert.equal(screen.config.ranges.tokenAgeSec.min, 5400);
    assert.equal(screen.config.ranges.tokenVolumeUsd_1h.min, 4000);
    assert.equal(screen.config.ranges.poolVolumeUsd_1h.min, 1000);
    await page.locator('[data-mode="limit-order"]').click();
    const row = page.getByRole('button', { name: /IMAGINE-SOL/ });
    await row.waitFor();
    assert.equal(legacyScreens.at(-1).mode, 'limit-order');
    assert.equal(legacyScreens.at(-1).filter, 'near');
    assert.equal(legacyScreens.at(-1).timeframe, '15m');
    assert.equal(legacyScreens.at(-1).nearPct, '4');
    assert.equal(legacyScreens.at(-1).maxMarketCapUsd, undefined);
    await page.getByText('0%', { exact: true }).waitFor();
    assert.equal(await page.getByText('Pool Whale Aktif', { exact: true }).isVisible(), false);
    for (const [label, key] of [['Support', 'support'], ['Baru', 'new'], ['Semua', 'all'], ['Dekat', 'near']]) {
      const pending = page.waitForResponse(res => new URL(res.url()).searchParams.get('filter') === key);
      await page.getByRole('button', { name: label, exact: true }).click();
      await pending;
    }
    if (screenshotDir) for (const theme of ['dark', 'light']) {
      await page.evaluate(mode => document.documentElement.dataset.theme = mode, theme);
      await page.screenshot({ path: path.join(screenshotDir, `limit-order-${width}-${theme}.png`) });
    }
    await page.locator('[data-lo-filter]').click();
    const loFilter = page.getByRole('dialog', { name: 'Filter Limit Order' });
    assert.equal(await loFilter.getByText('Pool & Farming', { exact: true }).count(), 0);
    if (screenshotDir) for (const theme of ['dark', 'light']) {
      await page.evaluate(mode => document.documentElement.dataset.theme = mode, theme);
      await page.screenshot({ path: path.join(screenshotDir, `limit-order-filter-${width}-${theme}.png`) });
    }
    await loFilter.getByRole('button', { name: 'Batal' }).click();
    await page.locator('[data-frame]').selectOption('4h');
    await row.waitFor();
    await page.locator('[data-mode="dlmm"]').click();
    await early.waitFor();
    await page.getByRole('button', { name: 'Filter (5)', exact: true }).waitFor();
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
      await page.getByRole('button', { name: 'Filter (5)', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Filter (5)', exact: true }).click();
      const restored = page.getByRole('dialog', { name: 'Filter DLMM' });
      await restored.getByRole('button', { name: 'Token', exact: true }).click();
      await expectValue(restored.getByRole('textbox', { name: 'Umur token Min' }), '1,5');
      await restored.getByRole('button', { name: 'Reset', exact: true }).click();
      await expectValue(restored.getByRole('textbox', { name: 'Market cap Maks', exact: true }), '');
      await restored.getByRole('button', { name: 'Batal', exact: true }).click();
      await page.getByRole('button', { name: 'Filter (5)', exact: true }).waitFor();
    }
    await page.locator('[data-mode="limit-order"]').click();
    assert.equal(await page.locator('[data-frame]').inputValue(), '4h');
    await row.click();
    let detail = page.getByRole('dialog');
    await detail.getByText('0,0000319746', { exact: false }).waitFor();
    await detail.getByText('-15,65% · 24j · Pool', { exact: true }).waitFor();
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
    const screenCount = screens.length + legacyScreens.length;
    await volume.uncheck();
    await detail.getByRole('checkbox', { name: 'Log' }).check();
    await detail.locator('[data-chart-price]').selectOption('USD');
    await detail.getByText('OHLCV historis dalam USD tidak tersedia.').waitFor();
    await detail.locator('[data-chart-price]').selectOption('SOL');
    assert.equal(screens.length + legacyScreens.length, screenCount);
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
