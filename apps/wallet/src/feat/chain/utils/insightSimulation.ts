/** Illustrative stationary-block bootstrap, not a calibrated price prediction.
 * Resamples consecutive daily log-return shocks in mean seven-day blocks.
 * Historical drift is removed; growth remains an explicit user-profile assumption.
 * A fixed seed keeps results reproducible for the same inputs.
 */
type Point = { t: number; value: number };
const DAY = 86_400_000;

export function dailyCloses(points: readonly Point[]): Point[] {
  const days = new Map<number, Point>();
  for (const p of points) {
    if (!Number.isFinite(p.t) || !Number.isFinite(p.value) || p.value <= 0) continue;
    const day = Math.floor(p.t / DAY);
    if (!days.has(day) || days.get(day)!.t <= p.t) days.set(day, p);
  }
  return [...days].sort(([a], [b]) => a - b).map(([day, p]) => ({ t: day * DAY, value: p.value }));
}

/** Fixed quantities on exact common daily closes. Never interpolate a missing
 * quote or turn a missing token history into a flat, apparently safe exposure.
 */
export function holdingsBackcast(assets: { units: number; prices: readonly Point[] }[], cash: number): Point[] {
  if (!assets.length || !Number.isFinite(cash) || cash < 0 || assets.some((a) => !Number.isFinite(a.units) || a.units <= 0)) return [];
  const closes = assets.map((a) => new Map(dailyCloses(a.prices).map((p) => [p.t, p.value])));
  return [...closes[0].keys()].sort((a, b) => a - b)
    .filter((t) => closes.every((days) => days.has(t)))
    .map((t) => ({ t, value: cash + assets.reduce((sum, a, i) => sum + a.units * closes[i].get(t)!, 0) }));
}

export function simulatePortfolio(input: {
  history: readonly Point[]; total: number; monthly: number; months: number;
  annualReturn: number; start: number;
}): { path: Point[]; band: { t: number; low: number; high: number }[] } | null {
  const closes = dailyCloses(input.history);
  const returns: number[] = [];
  let consecutive = 0;
  for (let i = 1; i < closes.length; i++) {
    if (closes[i].t - closes[i - 1].t !== DAY) {
      // Do not join unrelated blocks across a gap.
      if (consecutive < 30) returns.length = 0;
      else break;
      consecutive = 0;
      continue;
    }
    returns.push(Math.log(closes[i].value / closes[i - 1].value));
    consecutive++;
  }
  if (returns.length < 30 || !Number.isFinite(input.total) || input.total < 0 ||
      !Number.isFinite(input.monthly) || input.monthly < 0 ||
      !Number.isInteger(input.months) || input.months < 1 || input.months > 120 ||
      !Number.isFinite(input.start) || !Number.isFinite(input.annualReturn) || input.annualReturn <= -1) return null;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const drift = Math.log1p(input.annualReturn / 12) * 12 / 365;
  let seed = 0x504944;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const paths: Point[][] = [];
  // Monthly closes preserve genuine uneven outcomes without rendering thousands of points.
  for (let sample = 0; sample < 128; sample++) {
    let value = input.total;
    let index = Math.floor(random() * returns.length);
    let day = 0;
    const path = [{ t: input.start, value }];
    for (let month = 1; month <= input.months; month++) {
      const endDay = Math.round(month * 365 / 12);
      for (; day < endDay; day++) {
        if (random() < 1 / 7 || index >= returns.length) index = Math.floor(random() * returns.length);
        value *= Math.exp(drift + returns[index++] - mean);
      }
      value += input.monthly; // End-of-month contribution.
      if (!Number.isFinite(value)) return null;
      path.push({ t: input.start + endDay * DAY, value });
    }
    paths.push(path);
  }
  const ordered = [...paths].sort((a, b) => a[input.months].value - b[input.months].value);
  return {
    // One complete trajectory, not pointwise quantiles stitched into a fake path.
    path: ordered[64],
    band: paths[0].map((p, i) => {
      const values = paths.map((path) => path[i].value).sort((a, b) => a - b);
      return { t: p.t, low: values[12], high: values[115] };
    }),
  };
}

/** Research v0.1 circulating-cap bins, descriptive only. Never use FDV here. */
export function cryptoSize(cap: number | null | undefined): string {
  if (cap == null || !Number.isFinite(cap) || cap <= 0) return "Size unknown";
  if (cap >= 10e9) return "Large cap";
  if (cap >= 1e9) return "Mid cap";
  if (cap >= 100e6) return "Small cap";
  return "Micro cap";
}

export function priceDiagnostics(points: readonly Point[]) {
  const closes = dailyCloses(points);
  const returns = closes.slice(1).flatMap((p, i) => p.t - closes[i].t === DAY ? [p.value / closes[i].value - 1] : []);
  const mean = returns.reduce((a, b) => a + b, 0) / (returns.length || 1);
  const volatility = returns.length > 1
    ? Math.sqrt(returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1) * 365) : null;
  let peak = 0;
  let drawdown = 0;
  for (const p of closes) {
    peak = Math.max(peak, p.value);
    drawdown = Math.max(drawdown, 1 - p.value / peak);
  }
  return { volatility, drawdown: closes.length > 1 ? drawdown : null, days: closes.length };
}
