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
  return {
    ...rangeAxis(minBin, maxBin, currentBin, 1),
    prices,
    lowerPct: 100 * Math.expm1((minBin - currentBin) * step),
    upperPct: 100 * Math.expm1((maxBin - currentBin) * step),
  };
}

function rangeAxis(minBin: number, maxBin: number, currentBin: number, minimumPadding: number) {
  // Expand the shared bin axis to fit the active bin even outside the position.
  const start = Math.min(minBin, currentBin);
  const end = Math.max(maxBin, currentBin);
  const padding = Math.max(minimumPadding, (end - start) * 0.08);
  const plot = (bin: number) => 100 * (bin - start + padding) / (end - start + 2 * padding);
  return {
    lower: plot(minBin), upper: plot(maxBin), active: plot(currentBin),
    direction: currentBin < minBin ? 'below' : currentBin > maxBin ? 'above' : 'inside',
  };
}

export function indexedPriceRange(low: number, high: number, current: number, reversed = false, exclusiveHigh = false) {
  if (low > high || ![low, high, current].every(value => value > 0 && Number.isFinite(value))) return null;
  const prices = reversed ? [1 / high, 1 / current, 1 / low] as const : [low, current, high] as const;
  if (!prices.every(value => value > 0 && Number.isFinite(value))) return null;
  const [lower, active, upper] = prices.map(Math.log);
  const axis = rangeAxis(lower, upper, active, 0.0001);
  if (exclusiveHigh && current === high) return {
    ...axis, prices, lowerPct: 100 * (prices[0] / prices[1] - 1), upperPct: 100 * (prices[2] / prices[1] - 1),
    direction: reversed ? 'below' : 'above',
  };
  return { ...axis, prices, lowerPct: 100 * (prices[0] / prices[1] - 1), upperPct: 100 * (prices[2] / prices[1] - 1) };
}
