// Insight model: bucket classification, risk profile scoring and projection.
// Pure functions so the page stays UI and the test suite can pin the math
// (`test/insight.test.mjs`). No SDK reads here — the page feeds it Home's data.

export const BUCKETS = ["Crypto", "Stablecoins", "Gold", "Stocks", "ETFs"] as const;
export type Bucket = (typeof BUCKETS)[number];

// Ponytail: symbol/name heuristics, no on-chain taxonomy exists. Unknown
// tokens stay Crypto (the safe default). Upgrade when the registry learns a
// real asset-class field.
const STABLES = new Set(["USDC", "USDT", "PYUSD", "USDS", "DAI", "FDUSD", "TUSD", "USDG", "USDE", "USD1", "EURC"]);
const GOLDS = new Set(["XAUT", "PAXG", "KGLD", "XAUM"]);
const ETFS = new Set(["SPYX", "QQQX", "VTIX", "IVVX", "VOX", "VOO", "SPY", "QQQ", "VTI", "IVV"]);

export function bucketOf(coin: { symbol?: string; name?: string }): Bucket {
  const symbol = (coin.symbol ?? "").toUpperCase();
  const name = (coin.name ?? "").toUpperCase();
  if (GOLDS.has(symbol) || /GOLD/.test(name)) return "Gold";
  if (STABLES.has(symbol)) return "Stablecoins";
  if (ETFS.has(symbol) || /ETF|INDEX FUND/.test(name)) return "ETFs";
  if (/X$/.test(symbol) || /TOKENIZED|SHARES/.test(name)) return "Stocks";
  return "Crypto";
}

export type ProfileKey = "conservative" | "balanced" | "aggressive";

export const PROFILES: Record<
  ProfileKey,
  { label: string; annualReturn: number; vol: number; target: Record<Bucket, number> }
> = {
  conservative: {
    label: "Conservative",
    annualReturn: 0.04,
    vol: 0.06,
    target: { Crypto: 15, Stablecoins: 55, Gold: 15, Stocks: 10, ETFs: 5 },
  },
  balanced: {
    label: "Moderate",
    annualReturn: 0.07,
    vol: 0.14,
    target: { Crypto: 35, Stablecoins: 35, Gold: 10, Stocks: 10, ETFs: 10 },
  },
  aggressive: {
    label: "Aggressive",
    annualReturn: 0.1,
    vol: 0.27,
    target: { Crypto: 55, Stablecoins: 20, Gold: 10, Stocks: 5, ETFs: 10 },
  },
};

/** The 1–10 risk level → profile band: 1–3 conservative, 4–7 moderate,
 *  8–10 aggressive. */
export function profileOfLevel(level: number): ProfileKey {
  if (level <= 3) return "conservative";
  if (level <= 7) return "balanced";
  return "aggressive";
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
