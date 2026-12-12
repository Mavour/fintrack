// Reported spam airdrops, identified by their Elysium contracts.
const ELYSIUM_SPAM_CONTRACTS = new Set([
  '0xb13b9c26056705c013781702f87459514d23f86b', // $TZER0
  '0xeeded0dc8fed5635ae3088e5524ddf18d85d5f32', // $OVRA
]);

export function isKnownWalletSpam(chain: string, contract: unknown): boolean {
  return chain === 'elysium' && typeof contract === 'string' && ELYSIUM_SPAM_CONTRACTS.has(contract.toLowerCase());
}
