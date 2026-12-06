export const cashTransfers = {
  withdrawal: { category: 'Tarik Tunai', from: 'bank', to: 'cash' },
  deposit: { category: 'Setor Tunai', from: 'cash', to: 'bank' },
} as const;

export function cashTransferKind(kind: string, category?: string): keyof typeof cashTransfers | undefined {
  if (kind === 'withdrawal' || kind === 'deposit') return kind;
  if (kind === 'transfer') {
    if (category === cashTransfers.withdrawal.category) return 'withdrawal';
    if (category === cashTransfers.deposit.category) return 'deposit';
  }
}
