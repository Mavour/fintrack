export const scannerFrames = ['5m', '15m', '1h', '4h'] as const;
export const scannerAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const scannerFrameSeconds = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 };
export type ScannerFrame = typeof scannerFrames[number];

const symbols: Record<string, string> = {
  So11111111111111111111111111111111111111112: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
};
export function mintLabel(mint: string) {
  return symbols[mint] ?? `${mint.slice(0, 5)}…${mint.slice(-4)}`;
}

export const screeningRanges = {
  Volume5mUsd: 'Volume 5m · USD', Volume1hUsd: 'Volume 1h · USD', Volume6hUsd: 'Volume 6h · USD', Volume24hUsd: 'Volume 24h · USD',
  MarketCapUsd: 'Market cap · USD', FdvUsd: 'FDV · USD', TvlUsd: 'TVL · USD',
  PoolAgeSec: 'Umur pool · detik', TokenAgeSec: 'Umur token · detik', Holders: 'Holder',
  Transactions: 'Transaksi pool', Traders: 'Trader pool', OrganicScore: 'Skor organik', FeeTvlPct: 'Fee / TVL · %',
  BinStepBps: 'Bin step · bps', TickSpacing: 'Tick spacing Pro', BaseFeePct: 'Fee dasar · %',
  DynamicFeePct: 'Fee dinamis · %', StDistancePct: 'Jarak Supertrend · %',
} as const;
export const screeningBounds = Object.keys(screeningRanges).flatMap(key => ['min' + key, 'max' + key]);
export const screeningSorts = {
  distance: 'Jarak Supertrend', volume: 'Volume', tvl: 'TVL pool', feeTvl: 'Fee / TVL',
  marketCap: 'Market cap', age: 'Umur pool', organic: 'Skor organik', newest: 'Pool terbaru',
  fdv: 'FDV', holders: 'Holder', transactions: 'Transaksi', traders: 'Trader', baseFee: 'Fee dasar', dynamicFee: 'Fee dinamis',
} as const;
