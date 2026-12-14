// Entry price of a holding: the units-weighted average of what the wallet
// acquired, priced off the token's own price history at each acquisition time.

export type BuyLot = { at: number; units: number };

/**
 * Nearest series price at `at`. A lot outside the series takes the edge price:
 * token candles only reach ~180 days back, so an older buy is priced at the
 * oldest price we have instead of dropping out of the average.
 */
function priceAt(points: readonly [number, number][], at: number): number | null {
  if (points.length === 0) return null;
  if (at <= points[0][0]) return points[0][1];
  if (at >= points[points.length - 1][0]) return points[points.length - 1][1];
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < at) lo = mid + 1;
    else hi = mid;
  }
  const after = points[lo];
  const before = points[Math.max(0, lo - 1)];
  return Math.abs(after[0] - at) <= Math.abs(at - before[0]) ? after[1] : before[1];
}

/** Weighted-average entry price over the lots that have a price in `points`. */
export function averageEntry(lots: readonly BuyLot[], points: readonly [number, number][]): number | null {
  let cost = 0;
  let units = 0;
  for (const lot of lots) {
    if (!(lot.units > 0)) continue;
    const price = priceAt(points, lot.at);
    if (price === null || !Number.isFinite(price) || price <= 0) continue;
    cost += price * lot.units;
    units += lot.units;
  }
  return units > 0 ? cost / units : null;
}
