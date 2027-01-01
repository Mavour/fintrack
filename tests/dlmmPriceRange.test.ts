import { expect, it } from 'vitest';
import { dlmmPriceRange } from '../src/web/lib/dlmmPriceRange.js';

const position = {
  lower_bin: -208, active_bin: -185, upper_bin: -140,
  price_basis: { bin_step: 100, decimals_x: 9, decimals_y: 6 },
};

it('prices the bins in quote tokens and plots an off-center active bin on the bin scale', () => {
  const range = dlmmPriceRange(position)!;
  expect(range.prices[1]).toBeCloseTo(1000 * 1.01 ** -185, 8);
  expect(range.lowerPct).toBeCloseTo(-20.5, 1);
  expect(range.upperPct).toBeCloseTo(56.5, 1);
  expect(range.direction).toBe('inside');
  expect((range.active - range.lower) / (range.upper - range.lower)).toBeCloseTo(23 / 68, 10);
});

it.each([
  [-210, 'below', 'lower', 'above'],
  [-130, 'above', 'upper', 'below'],
] as const)('plots bin %i outside the correct boundary', (active_bin, direction, bound, reversedDirection) => {
  const updated = { ...position, active_bin };
  const range = dlmmPriceRange(updated)!;
  expect(range.direction).toBe(direction);
  expect(Math.sign(range.active - range[bound])).toBe(direction === 'below' ? -1 : 1);
  expect(Math.sign(range.lowerPct)).toBe(direction === 'below' ? 1 : -1);
  expect(Math.sign(range.upperPct)).toBe(direction === 'below' ? 1 : -1);
  expect(dlmmPriceRange(updated, true)?.direction).toBe(reversedDirection);
});

it('reverses the quote, swaps the reciprocal bounds and mirrors the marker', () => {
  const direct = dlmmPriceRange(position)!;
  const reversed = dlmmPriceRange(position, true)!;
  expect(reversed.prices[0]).toBeCloseTo(1 / direct.prices[2], 12);
  expect(reversed.prices[1]).toBeCloseTo(1 / direct.prices[1], 12);
  expect(reversed.prices[2]).toBeCloseTo(1 / direct.prices[0], 12);
  expect(reversed.lowerPct).toBeCloseTo((direct.prices[1] / direct.prices[2] - 1) * 100, 10);
  expect(reversed.upperPct).toBeCloseTo((direct.prices[1] / direct.prices[0] - 1) * 100, 10);
  expect(reversed.active).toBeCloseTo(100 - direct.active, 10);
});

it('handles a single-bin position and includes the active boundary', () => {
  const range = dlmmPriceRange({ ...position, lower_bin: -185, upper_bin: -185 })!;
  expect(range).toMatchObject({ lower: 50, upper: 50, active: 50, lowerPct: 0, upperPct: 0, direction: 'inside' });
});

it('returns no range for empty, older or invalid snapshots', () => {
  expect(dlmmPriceRange({})).toBeNull();
  expect(dlmmPriceRange({ ...position, price_basis: undefined })).toBeNull();
  expect(dlmmPriceRange({ ...position, lower_bin: 1 })).toBeNull();
  expect(dlmmPriceRange({ ...position, price_basis: { ...position.price_basis, bin_step: 0 } })).toBeNull();
});
