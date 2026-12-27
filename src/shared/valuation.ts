export interface ValuationCoverage {
  /** When false, aggregates cover only the values currently available. */
  complete: boolean;
  missing_prices: Array<'manual' | 'wallet' | 'defi' | 'lp'>;
  missing_fx: boolean;
  pending_wallets?: number;
}
