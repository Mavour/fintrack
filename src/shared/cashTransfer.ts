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
