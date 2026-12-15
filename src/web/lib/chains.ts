export const CHAIN_LABELS: Record<string, string> = {
  evm: 'EVM',
  solana: 'Solana',
  eth: 'Ethereum',
  ethereum: 'Ethereum',
  arb: 'Arbitrum',
  arbitrum: 'Arbitrum',
  base: 'Base',
  bsc: 'BSC',
  polygon: 'Polygon',
  op: 'Optimism',
  optimism: 'Optimism',
  avax: 'Avalanche',
  avalanche: 'Avalanche',
  hypercore: 'HyperCore',
  hyperevm: 'HyperEVM',
  hype: 'HyperEVM',
  elysium: 'Elysium',
  robinhood: 'Robinhood Chain',
};

export function chainLabel(chainId: string, fallback?: string): string {
  return CHAIN_LABELS[chainId.toLowerCase()] ?? fallback ?? chainId;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export { esc };

export function chainBadge(chainId: string, chainName?: string): string {
  const label = esc(chainLabel(chainId, chainName));
  return `<span class="chain-badge"><span class="dot"></span>${label}</span>`;
}

/** Theme-aware chip for wallet label. Bila href diisi → chip jadi link tab baru. */
export function walletChip(label: string, href?: string | null): string {
  const inner = esc(label);
  if (href) return `<a class="wallet-chip" href="${esc(href)}" target="_blank" rel="noopener" title="Lihat detail onchain">${inner}</a>`;
  return `<span class="wallet-chip">${inner}</span>`;
}

/** URL detail onchain per alamat: Solana → Jupiter Portfolio, EVM → DeBank. */
export function walletUrl(address: string): string {
  const a = address.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return `https://debank.com/profile/${a}`;
  return `https://jup.ag/portfolio/${a}`;
}

/** Alamat pendek sebagai link detail onchain (tab baru). */
export function shortAddrLink(addr: string): string {
  return `<a href="${esc(walletUrl(addr))}" target="_blank" rel="noopener" title="Lihat detail onchain"><strong>${shortAddr(addr)}</strong></a>`;
}

/** Short address with copy button (address stays visible in privat mode, shortened). */
export function shortAddr(addr: string): string {
  if (addr.length <= 10) return esc(addr);
  return esc(`${addr.slice(0, 4)}…${addr.slice(-4)}`);
}
