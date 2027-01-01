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
