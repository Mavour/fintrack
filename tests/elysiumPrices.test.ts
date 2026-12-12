import { afterEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { refreshWalletPrices } from '../src/server/services/priceTier.js';
import { commitPositions } from '../src/server/services/walletSync.js';
import { createWallet } from '../src/server/services/walletRegistry.js';
import { getUnifiedPortfolio } from '../src/server/services/portfolioService.js';

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('prices Elysium by contract and Robinhood ETH even when native CoinGecko works: %s', async (nativeAvailable) => {
  const db = new Database(':memory:');
  try {
    db.exec(fs.readFileSync(new URL('../src/server/db/schema.sql', import.meta.url), 'utf8'));
    const wallet = createWallet(db, 'EVM', '0xdf00a1295b384cd641086a40569501547077d14c', 'evm');
    const contract = '0xd56786d59f898ab020f386bc21fc08bfd576a942';
    commitPositions(db, wallet.id, [
      { chain_id: 'elysium', kind: 'token', protocol: 'elysium', symbol: 'USDC', name: 'USDC', amount: '3', price_usd: null, value_usd: null, meta: { token_id: contract } },
      { chain_id: 'robinhood', kind: 'token', protocol: 'robinhood', symbol: 'ETH', name: 'ETH', amount: '0.1', price_usd: null, value_usd: null, meta: { token_id: null, coingecko_id: 'ethereum' } },
    ]);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/simple/price?')) return { ok: nativeAvailable, status: nativeAvailable ? 200 : 429, json: async () => ({ ethereum: { usd: 2000 } }) } as Response;
      if (url.includes('/simple/token_price/')) return { ok: true, json: async () => ({}) } as Response;
      if (url.includes('/tokens/v1/ethereum/')) return { ok: true, json: async () => [
        { chainId: 'ethereum', baseToken: { address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2' }, priceUsd: '2000', liquidity: { usd: 100000 } },
      ] } as Response;
      expect(url).toContain('/tokens/v1/elysium/');
      return { ok: true, json: async () => [
        { chainId: 'ethereum', baseToken: { address: contract }, priceUsd: '1', liquidity: { usd: 99999999 } },
        { chainId: 'elysium', baseToken: { address: contract }, priceUsd: '10', liquidity: { usd: 1 } },
        { chainId: 'elysium', baseToken: { address: contract }, priceUsd: '0.001511', liquidity: { usd: 1000 } },
      ] } as Response;
    }));
    await refreshWalletPrices(db);
    const rows = db.prepare('SELECT chain_id, price_usd, value_usd FROM wallet_positions ORDER BY chain_id').all();
    expect(rows).toEqual([
      { chain_id: 'elysium', price_usd: 0.001511, value_usd: 0.004533 },
      { chain_id: 'robinhood', price_usd: 2000, value_usd: 200 },
    ]);
  } finally { db.close(); }
});

it.each([true, false])('excludes reported airdrops and only clears other ineligible quotes after a successful refresh: %s', async (dexAvailable) => {
  const db = new Database(':memory:');
  try {
    db.exec(fs.readFileSync(new URL('../src/server/db/schema.sql', import.meta.url), 'utf8'));
    db.prepare("INSERT INTO fx_cache (pair, rate) VALUES ('USDIDR', 16000)").run();
    const wallet = createWallet(db, 'EVM', '0x2222222222222222222222222222222222222222', 'evm');
    const tzer0 = '0xB13B9C26056705C013781702F87459514D23F86B';
    const ovra = '0xeeded0dc8fed5635ae3088e5524ddf18d85d5f32';
    const thin = '0x3333333333333333333333333333333333333333';
    const liquid = '0x4444444444444444444444444444444444444444';
    commitPositions(db, wallet.id, [
      { chain_id: 'elysium', kind: 'token', protocol: 'elysium', symbol: '$TZER0', name: 'Tzer0dotfun', amount: '5000000', price_usd: 0.00002327, value_usd: 116.35, meta: { token_id: tzer0 } },
      { chain_id: 'elysium', kind: 'token', protocol: 'elysium', symbol: '$OVRA', name: 'Overdriveagents', amount: '5000000', price_usd: 0.00002116, value_usd: 105.8, meta: { token_id: ovra } },
      { chain_id: 'elysium', kind: 'token', protocol: 'elysium', symbol: 'THIN', name: 'Thin pool', amount: '10', price_usd: 2, value_usd: 20, meta: { token_id: thin } },
      { chain_id: 'elysium', kind: 'token', protocol: 'elysium', symbol: 'LIQUID', name: 'Liquid pool', amount: '10', price_usd: 2, value_usd: 20, meta: { token_id: liquid } },
    ]);
    expect(getUnifiedPortfolio(db).total_value_idr).toBe(640_000);
    const fetch = vi.fn(async () => new Response(JSON.stringify([
      { chainId: 'elysium', baseToken: { address: thin }, priceUsd: '50' },
      { chainId: 'elysium', baseToken: { address: thin }, priceUsd: '50', liquidity: { usd: 999 } },
      { chainId: 'elysium', baseToken: { address: liquid }, priceUsd: '2', liquidity: { usd: 1000 } },
      { chainId: 'elysium', baseToken: { address: ovra }, priceUsd: '50', liquidity: { usd: 10000 } },
    ]), { status: dexAvailable ? 200 : 503 }));
    vi.stubGlobal('fetch', fetch);

    expect((await refreshWalletPrices(db)).updated).toBe(dexAvailable ? 3 : 2);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      `https://api.dexscreener.com/tokens/v1/elysium/${thin},${liquid}`, expect.anything(),
    );
    expect(db.prepare('SELECT symbol, amount, price_usd, value_usd FROM wallet_positions ORDER BY id').all()).toEqual([
      { symbol: '$TZER0', amount: '5000000', price_usd: null, value_usd: null },
      { symbol: '$OVRA', amount: '5000000', price_usd: null, value_usd: null },
      { symbol: 'THIN', amount: '10', price_usd: dexAvailable ? null : 2, value_usd: dexAvailable ? null : 20 },
      { symbol: 'LIQUID', amount: '10', price_usd: 2, value_usd: 20 },
    ]);
    expect(getUnifiedPortfolio(db).total_value_idr).toBe(dexAvailable ? 320_000 : 640_000);
    expect((await refreshWalletPrices(db)).updated).toBe(0);
  } finally { db.close(); }
});
