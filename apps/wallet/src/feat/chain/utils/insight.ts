// Insight model: bucket classification, risk profile scoring and projection.
// Pure functions so the page stays UI and the test suite can pin the math
// (`test/insight.test.mjs`). No SDK reads here — the page feeds it Home's data.

export const BUCKETS = ["Crypto", "Crypto ETFs", "Stablecoins", "Gold", "Stocks", "Equity ETFs"] as const;
export type Bucket = (typeof BUCKETS)[number];

// Ponytail: symbol/name heuristics, no on-chain taxonomy exists. Unknown
// tokens stay Crypto (the safe default). Upgrade when the registry learns a
// real asset-class field.
const STABLES = new Set(["USDC", "USDT", "PYUSD", "USDS", "DAI", "FDUSD", "TUSD", "USDG", "USDE", "USD1", "EURC"]);
const GOLDS = new Set(["XAUT", "PAXG", "KGLD", "XAUM"]);
// Crypto index tokens: an ETF-style basket of crypto assets, distinct from
// equity ETFs and from a single crypto holding.
const CRYPTO_ETFS = new Set(["CMC20"]);
const ETFS = new Set(["SPYX", "QQQX", "VTIX", "IVVX", "VOX", "VOO", "SPY", "QQQ", "VTI", "IVV"]);
const STOCKS = new Set(["AAPLX", "AMZNX", "GOOGLX", "METAX", "MSFTX", "NVDAX", "TSLAX", "COINX", "HOODX", "MSTRX", "CRCLX"]);

export function bucketOf(coin: { symbol?: string; name?: string }): Bucket {
  const symbol = (coin.symbol ?? "").toUpperCase();
  const name = (coin.name ?? "").toUpperCase();
  if (GOLDS.has(symbol) || /GOLD/.test(name)) return "Gold";
  if (STABLES.has(symbol)) return "Stablecoins";
  if (CRYPTO_ETFS.has(symbol) || /COINMARKETCAP ?20|CRYPTO (INDEX )?ETF/.test(name)) return "Crypto ETFs";
  if (ETFS.has(symbol) || /ETF|INDEX FUND/.test(name)) return "Equity ETFs";
  if (STOCKS.has(symbol) || /XSTOCK|TOKENIZED (STOCK|EQUITY)|\bSHARES\b/.test(name)) return "Stocks";
  return "Crypto";
}

export type ProfileKey = "conservative" | "balanced" | "aggressive";

// Cross-asset risk scoring (research v0.1): seven-calendar-day historical
// ES95, fixed score boundaries, and the five ordinal levels. Unrated is
// represented by a null indicator rather than a level.
export const ES95_BOUNDARIES = [0.0025, 0.005, 0.01, 0.02, 0.04, 0.08, 0.12, 0.2, 0.35] as const;
export const RISK_LEVELS = ["Very Low", "Low", "Moderate", "High", "Very High"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const PROFILES: Record<
  ProfileKey,
  { label: string; annualReturn: number; vol: number; target: Record<Bucket, number> }
> = {
  conservative: {
    label: "Conservative",
    annualReturn: 0.04,
    vol: 0.06,
    target: { Crypto: 0, "Crypto ETFs": 0, Stablecoins: 60, Gold: 20, Stocks: 5, "Equity ETFs": 15 },
  },
  balanced: {
    label: "Moderate",
    annualReturn: 0.07,
    vol: 0.14,
    target: { Crypto: 25, "Crypto ETFs": 10, Stablecoins: 35, Gold: 10, Stocks: 10, "Equity ETFs": 10 },
  },
  aggressive: {
    label: "Aggressive",
    annualReturn: 0.1,
    vol: 0.27,
    target: { Crypto: 40, "Crypto ETFs": 20, Stablecoins: 10, Gold: 5, Stocks: 10, "Equity ETFs": 15 },
  },
};

/** The 1–10 risk level → profile band: 1–3 conservative, 4–7 moderate,
 *  8–10 aggressive. */
export function profileOfLevel(level: number): ProfileKey {
  if (level <= 3) return "conservative";
  if (level <= 7) return "balanced";
  return "aggressive";
}

/** Product planning preset: balance-weighted mean of the selected assets'
 *  class risk presets (1–10). Null when nothing is selected. This is not the
 *  validated portfolio market assessment (research §VII). */
export function profileScoreFromAssets(
  entries: readonly { risk: number | null; weight: number }[],
): number | null {
  const valid = entries.filter(
    (e): e is { risk: number; weight: number } =>
      e.risk !== null && Number.isFinite(e.risk) && Number.isFinite(e.weight) && e.weight >= 0,
  );
  if (valid.length === 0) return null;
  const total = valid.reduce((sum, e) => sum + e.weight, 0);
  return total > 0
    ? valid.reduce((sum, e) => sum + e.risk * e.weight, 0) / total
    : valid.reduce((sum, e) => sum + e.risk, 0) / valid.length;
}

/** Clamp to 1–10 on the stored half-step grid. */
export function roundHalfStep(value: number): number {
  return Math.min(10, Math.max(1, Math.round(value * 2) / 2));
}

/** Adaptive drift tolerance for a bucket: 25% of the target weight, at least
 *  1pt and at most 10pt. A 5% target therefore flags a 0% holding (5pt off),
 *  while a 60% target tolerates normal rebalance noise up to 10pt. A 0% target
 *  tolerates nothing. */
export function driftTolerancePts(targetPct: number): number {
  if (!Number.isFinite(targetPct) || targetPct <= 0) return 0;
  return Math.max(1, Math.min(10, targetPct * 0.25));
}

/** Historical ES95 with fractional tail weighting (research Eq. 2–3). */
export function historicalEs95(losses: readonly number[]): number | null {
  const sorted = losses.filter(Number.isFinite).sort((a, b) => b - a);
  if (sorted.length === 0) return null;
  const q = 0.05 * sorted.length;
  const k = Math.floor(q);
  const theta = q - k;
  let tail = 0;
  for (let j = 0; j < k; j++) tail += sorted[j];
  if (theta > 0) tail += theta * sorted[k];
  return tail / q;
}

/** Research Eq. 9: integer score 1–10 from a clipped ES95 loss fraction. */
export function marketRiskScore(es95: number): number {
  const x = Math.max(0, es95);
  let score = 1;
  for (const boundary of ES95_BOUNDARIES) if (x >= boundary - 1e-12) score++;
  return score;
}

/** Research Eq. 10: score 1–10 → five ordinal levels (1–2 Very Low … 9–10 Very High). */
export function riskLevelOfScore(score: number): RiskLevel {
  const clamped = Math.min(10, Math.max(1, Math.round(score)));
  return RISK_LEVELS[Math.ceil(clamped / 2) - 1];
}

export interface MarketRiskIndicator {
  score: number;
  level: RiskLevel;
  /** Signed ES95 loss fraction (0.08 = 8%). */
  es95: number;
  observations: number;
}

const DAY_MS = 86_400_000;

/**
 * Portfolio market risk from current-composition daily values (research §VII):
 * 7-calendar-day simple returns on aligned daily closes, then ES95 and the
 * fixed score boundaries. Returns null (Unrated) when the common history is
 * too short to score.
 */
export function marketRiskFromSeries(series: readonly { t: number; value: number }[]): MarketRiskIndicator | null {
  const closes = new Map<number, number>();
  for (const point of series) {
    if (!Number.isFinite(point.t) || !Number.isFinite(point.value) || point.value <= 0) continue;
    closes.set(Math.floor(point.t / DAY_MS), point.value);
  }
  const days = [...closes.keys()].sort((a, b) => a - b);
  const returns: number[] = [];
  for (const day of days) {
    const previous = closes.get(day - 7);
    const current = closes.get(day);
    if (previous === undefined || current === undefined || previous <= 0) continue;
    returns.push(current / previous - 1);
  }
  // shortcut: API history ends at 365 days while the research gate asks for a
  // 2-year minimum; score on available history once there are enough 7-day
  // observations. Upgrade when the history endpoint exposes multi-year daily data.
  if (returns.length < 15) return null;
  const es95 = historicalEs95(returns.map((r) => -r));
  if (es95 === null) return null;
  const score = marketRiskScore(es95);
  return { score, level: riskLevelOfScore(score), es95, observations: returns.length };
}

/** Research §VII: each aligned seven-day scenario starts at CURRENT weights.
 * Exploratory only: the current source cannot meet the two-year research gate.
 * No interpolation, proxy substitution, or renormalization of missing holdings.
 */
export function portfolioMarketRisk(input: {
  assets: { weight: number; prices: readonly [number, number][] }[];
  cashWeight: number;
}): MarketRiskIndicator | null {
  const weight = input.cashWeight + input.assets.reduce((sum, a) => sum + a.weight, 0);
  if (!Number.isFinite(weight) || Math.abs(weight - 1) > 0.001 || input.cashWeight < 0 ||
      input.assets.some((a) => !Number.isFinite(a.weight) || a.weight <= 0)) return null;
  if (input.assets.length === 0) return null;
  const closes = input.assets.map((asset) => {
    const days = new Map<number, { t: number; value: number }>();
    for (const [t, value] of asset.prices) {
      if (!Number.isFinite(t) || !Number.isFinite(value) || value <= 0) continue;
      const day = Math.floor(t / DAY_MS);
      if (!days.has(day) || days.get(day)!.t <= t) days.set(day, { t, value });
    }
    return days;
  });
  const losses: number[] = [];
  for (const day of closes[0].keys()) {
    if (!closes.every((days) => days.has(day) && days.has(day - 7))) continue;
    const r = closes.reduce((sum, days, i) => sum + input.assets[i].weight * (days.get(day)!.value / days.get(day - 7)!.value - 1), 0);
    losses.push(-r);
  }
  if (losses.length < 15) return null;
  const es95 = historicalEs95(losses);
  if (es95 === null) return null;
  const score = marketRiskScore(es95);
  return { score, level: riskLevelOfScore(score), es95, observations: losses.length };
}

export interface ClassMetrics {
  risk: MarketRiskIndicator | null;
  /** Trailing annualized return from the same history; null when too short. */
  annualReturn: number | null;
}

// Class-level market proxies, so the class table does not go blank just
// because the wallet holds no representative asset. PAXG is the gold token on
// Ethereum; SOL and USDC are the native market pairs.
export const CLASS_PROXY_IDS: Partial<Record<Bucket, string>> = {
  Crypto: "solana",
  Stablecoins: "usd-coin",
  Gold: "eip155:1:0x45804880de22913dafe09f4980848ece6ecbaf78",
};

/**
 * Per-class diagnostics from the class's value-weighted history. Return is
 * historical (trailing, annualized), not a forecast; risk is the same ES95
 * score used for the portfolio.
 */
export function classMetricsFromSeries(series: readonly { t: number; value: number }[]): ClassMetrics {
  const risk = marketRiskFromSeries(series);
  const first = series[0];
  const last = series[series.length - 1];
  let annualReturn: number | null = null;
  if (first && last && first.value > 0 && last.value > 0 && last.t > first.t) {
    const years = (last.t - first.t) / (365 * DAY_MS);
    // Require at least a month of history before annualizing.
    if (years >= 30 / 365) annualReturn = (last.value / first.value) ** (1 / years) - 1;
  }
  return { risk, annualReturn };
}

/** Forecast horizons. `REAL_SHARE` is the share of the chart's time axis that
 *  shows real portfolio history; the yellow projection fills the rest. The
 *  split is data-driven, so a portfolio younger than that window simply gets a
 *  shorter actual leg (the public history endpoint caps at 365 days). */
export type Horizon = "1Y" | "3Y" | "5Y" | "10Y";
export const HORIZONS: readonly Horizon[] = ["1Y", "3Y", "5Y", "10Y"];
export const HORIZON_MONTHS: Record<Horizon, number> = { "1Y": 12, "3Y": 36, "5Y": 60, "10Y": 120 };
export const REAL_SHARE: Record<Horizon, number> = { "1Y": 0.5, "3Y": 0.4, "5Y": 0.4, "10Y": 0.3 };

/**
 * Portfolio value after `months`, compounding monthly at `annualReturn` plus
 * a monthly contribution. An assumption for the scenario, not a forecast.
 */
export function futureValue(total: number, monthly: number, months: number, annualReturn: number): number {
  const rate = annualReturn / 12;
  const growth = Math.pow(1 + rate, months);
  const contributions = rate > 0 ? monthly * ((growth - 1) / rate) : monthly * months;
  return total * growth + contributions;
}

/** Points of the yellow projection leg, from month 0 to `months`. */
export function projectionPoints(input: {
  total: number;
  monthly: number;
  months: number;
  annualReturn: number;
  samples?: number;
}): { month: number; value: number }[] {
  const samples = input.samples ?? 24;
  return Array.from({ length: samples + 1 }, (_, i) => {
    const month = (i / samples) * input.months;
    return { month, value: futureValue(input.total, input.monthly, month, input.annualReturn) };
  });
}

/** Headline numbers of the forecast section. */
export function projectValue(input: {
  total: number;
  monthly: number;
  years: number;
  annualReturn: number;
}): { future: number; contributed: number } {
  const months = input.years * 12;
  return {
    future: futureValue(input.total, input.monthly, months, input.annualReturn),
    contributed: input.monthly * months,
  };
}
