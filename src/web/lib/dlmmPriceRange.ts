import type { DlmmPosition } from '../../shared/meteoraDlmm.js';

export function dlmmPriceRange(position: Partial<DlmmPosition>, reversed = false) {
  const { price_basis: basis, lower_bin: lower, upper_bin: upper, active_bin: active } = position;
  if (!basis || lower == null || upper == null || active == null || lower > upper ||
      ![lower, upper, active, basis.bin_step, basis.decimals_x, basis.decimals_y].every(Number.isSafeInteger) ||
      basis.bin_step <= 0 || basis.decimals_x < 0 || basis.decimals_y < 0) return null;

  const minBin = reversed ? -upper : lower;
  const maxBin = reversed ? -lower : upper;
  const currentBin = reversed ? -active : active;
  const step = Math.log1p(basis.bin_step / 10_000);
  const decimals = (reversed ? -1 : 1) * (basis.decimals_x - basis.decimals_y);
  const price = (bin: number) => Math.exp(bin * step + decimals * Math.LN10);
  const prices = [price(minBin), price(currentBin), price(maxBin)] as const;
  if (!prices.every(value => Number.isFinite(value) && value > 0)) return null;

  // Expand the shared bin axis to fit the active bin even outside the position.
  const start = Math.min(minBin, currentBin);
  const end = Math.max(maxBin, currentBin);
  const padding = Math.max(1, (end - start) * 0.08);
  const plot = (bin: number) => 100 * (bin - start + padding) / (end - start + 2 * padding);
  return {
    prices,
    lowerPct: 100 * Math.expm1((minBin - currentBin) * step),
    upperPct: 100 * Math.expm1((maxBin - currentBin) * step),
    lower: plot(minBin), upper: plot(maxBin), active: plot(currentBin),
    direction: currentBin < minBin ? 'below' : currentBin > maxBin ? 'above' : 'inside',
  };
}
