export const cashTransfers = {
  withdrawal: { category: 'Tarik Tunai', from: 'bank', to: 'cash' },
  deposit: { category: 'Setor Tunai', from: 'cash', to: 'bank' },
  wallet_topup: { category: 'Top Up e-Wallet', from: 'bank', to: 'e_wallet' },
  wallet_withdrawal: { category: 'Tarik Tunai dari e-Wallet', from: 'e_wallet', to: 'cash' },
} as const;

export const externalTransferCategory = 'Transfer ke Orang Lain';
export const cashTransferKinds = ['withdrawal', 'deposit', 'wallet_topup', 'wallet_withdrawal'] as const;

export function cashTransferKind(kind: string, category?: string): keyof typeof cashTransfers | undefined {
  return cashTransferKinds.find((key) => kind === key || (kind === 'transfer' && category === cashTransfers[key].category));
}

export function supportsAdminFee(kind: string, category?: string): boolean {
  return kind === 'external_transfer' || kind === 'transfer' || Boolean(cashTransferKind(kind))
    || (kind === 'expense' && category === externalTransferCategory);
}

export const commonDestinationBanks = ['BCA', 'BNI', 'BRI', 'BTN', 'Mandiri', 'BSI', 'CIMB Niaga',
  'Danamon', 'Permata', 'OCBC', 'Maybank', 'Panin', 'Mega', 'BTPN', 'Jago', 'Jenius', 'SeaBank'] as const;

export function normalizeDestinationBank(value: string): string {
  const name = value.trim().replace(/\s+/g, ' ');
  const key = name.toLowerCase().replace(/^bank /, '');
  return commonDestinationBanks.find(bank => bank.toLowerCase() === key) ?? name;
}

export function bankFromAccountName(name: string): string {
  const words = ' ' + name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const matches = commonDestinationBanks.filter(bank => words.includes(' ' + bank.toLowerCase() + ' '));
  return matches.length === 1 ? matches[0] : '';
}

export function defaultBankTransferFee(origin: string, destination: string, method: string): number | null {
  if (!origin || !destination) return null;
  if (normalizeDestinationBank(origin).toLowerCase() === normalizeDestinationBank(destination).toLowerCase()) return 0;
  const key = method.trim().toLowerCase().replace(/\s+/g, ' ');
  if (key === 'transfer online') return 6500;
  if (key === 'bi-fast') return 2500;
  return null;
}
