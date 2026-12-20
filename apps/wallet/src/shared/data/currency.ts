// Display currency + API market rates for the All-Balance card.
// The preference itself is a Zustand store with persist over IndexedDB (Dexie
// `prefs` table): one async write path, no hand-rolled localStorage code.
// `hydrateCurrency()` runs once at boot so the first render already shows the
// stored choice. Rates come from `/v1/market/quotes` (server provider, cached
// per asset); null on failure so the card degrades to fiat + native amounts
// instead of crashing.

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { getQuotes, peekQuote } from "./marketApi.ts";
import { readPref, removePref, writePref } from "./db.ts";

export type Currency = "IDR" | "USD";

export const CURRENCIES: Currency[] = ["IDR", "USD"];

const useCurrencyStore = create<{ currency: Currency; set: (c: Currency) => void }>()(
  persist(
    (set) => ({ currency: "IDR", set: (currency) => set({ currency }) }),
    {
      name: "pid:currency",
      storage: createJSONStorage(() => ({
        getItem: (name) => readPref<string>(name),
        setItem: (name, value) => writePref(name, value),
        removeItem: (name) => removePref(name),
      })),
      // Anything but the two shipped values falls back to IDR.
      merge: (stored, current) => {
        const c = (stored as { currency?: unknown } | null)?.currency;
        return c === "IDR" || c === "USD" ? { ...current, currency: c } : current;
      },
    },
  ),
);

/** Load the stored preference before the first render (boot gate). */
export async function hydrateCurrency(): Promise<void> {
  await useCurrencyStore.persist.rehydrate();
}

export function getCurrency(): Currency {
  return useCurrencyStore.getState().currency;
}

export function setCurrency(c: Currency): void {
  useCurrencyStore.getState().set(c);
}

/** Subscribe to currency preference changes (useSyncExternalStore shape). */
export function subscribeCurrency(listener: () => void): () => void {
  return useCurrencyStore.subscribe(listener);
}

export interface Rates {
  stale?: boolean;
  observedAt?: number;
  solIdr: number;
  solUsd: number;
  /** IDR per 1 USD, derived from USDC-IDR (fallback when missing). */
  idrPerUsd: number;
  /** USDC/SPL-stablecoin unit prices for the breakdown total. */
  usdcIdr: number;
  usdcUsd: number;
  /** SOL market cap + 24h volume (coin detail "Market details"). */
  solMarketCapUsd?: number;
  solVolumeUsd24h?: number;
}

function ratesOf(
  sol: { priceIdr?: number; priceUsd: number | null; stale: boolean; observedAt: number; marketCapUsd?: number; volumeUsd24h?: number } | null | undefined,
  usdc: { priceIdr?: number; priceUsd: number | null; stale: boolean; observedAt: number } | null | undefined,
): Rates | null {
  if (!sol || !usdc || !sol.priceIdr || !usdc.priceIdr || !sol.priceUsd || !usdc.priceUsd || sol.priceUsd <= 0 || usdc.priceUsd <= 0) return null;
  return {
    stale: sol.stale || usdc.stale, observedAt: Math.min(sol.observedAt, usdc.observedAt),
    solIdr: sol.priceIdr, solUsd: sol.priceUsd,
    usdcIdr: usdc.priceIdr, usdcUsd: usdc.priceUsd,
    idrPerUsd: usdc.priceIdr / usdc.priceUsd,
    solMarketCapUsd: sol.marketCapUsd, solVolumeUsd24h: sol.volumeUsd24h,
  };
}

/** Sync seed for the first frame so a remounted Home does not flash a blank total. */
export function peekRates(): Rates | null {
  return ratesOf(peekQuote("coin:sol"), peekQuote("coin:usdc"));
}

export async function getRates(): Promise<Rates | null> {
  const quotes = await getQuotes(["coin:sol", "coin:usdc"]);
  return ratesOf(quotes.get("coin:sol"), quotes.get("coin:usdc"));
}

/** Whole-IDR string → display in the selected currency. */
export function formatIdrWhole(balanceIdr: string, currency: Currency, rates: Rates | null): string {
  const idr = Number(balanceIdr);
  if (!Number.isFinite(idr)) return "—";
  if (currency === "IDR") {
    return `${idr.toLocaleString("id-ID", { maximumFractionDigits: 0 })} IDR`;
  }
  const perUsd = rates?.idrPerUsd ?? NaN;
  if (!Number.isFinite(perUsd)) return "—";
  return `${(idr / perUsd).toLocaleString("en-US", { maximumFractionDigits: 2 })} USD`;
}

/** Total portfolio value display. Inputs are already in target-currency major units. */
export function formatTotal(total: number, currency: Currency): string {
  if (!Number.isFinite(total)) return "—";
  return currency === "IDR"
    ? `${total.toLocaleString("id-ID", { maximumFractionDigits: 0 })} IDR`
    : `${total.toLocaleString("en-US", { maximumFractionDigits: 2 })} USD`;
}

const SUBSCRIPT = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"];
function subscriptDigits(n: number): string {
  return String(n)
    .split("")
    .map((d) => SUBSCRIPT[Number(d)])
    .join("");
}

/**
 * Money that can be tiny (token unit price, per-holding value). No scientific
 * notation: below one unit it keeps significant digits, and past three leading
 * zeros it uses the compact zero-subscript form (0.0₄5835). IDR is a suffix
 * (`12.345,67 IDR`), USD a symbol prefix (`$12.34`). Non-finite → "--".
 */
export function formatAmount(value: number, currency: Currency): string {
  if (!Number.isFinite(value)) return "--";
  const sign = value < 0 ? "-" : "";
  const prefix = currency === "IDR" ? sign : `${sign}$`;
  const suffix = currency === "IDR" ? " IDR" : "";
  const abs = Math.abs(value);
  if (abs === 0) return `${prefix}0${suffix}`;
  if (abs >= 1) {
    const digits = currency === "IDR" ? 0 : 2;
    return `${prefix}${abs.toLocaleString(currency === "IDR" ? "id-ID" : "en-US", { maximumFractionDigits: digits })}${suffix}`;
  }
  const fraction = abs.toFixed(12).split(".")[1]?.replace(/0+$/, "") ?? "";
  const zeros = fraction.match(/^0*/)?.[0].length ?? 0;
  const mantissa = fraction.slice(zeros, zeros + 4).replace(/0+$/, "");
  // Nothing survives 12 decimals: a range beats printing "<0.000000001" as 0.
  if (!mantissa) return `${prefix}<0.000000001${suffix}`;
  if (zeros >= 3) {
    const sep = currency === "IDR" ? "," : ".";
    return `${prefix}0${sep}0${subscriptDigits(zeros)}${mantissa}${suffix}`;
  }
  return `${prefix}${abs.toLocaleString(currency === "IDR" ? "id-ID" : "en-US", { maximumFractionDigits: 6 })}${suffix}`;
}

/**
 * House rule: no trailing zero decimals — `formatFixed(1.5, 2)` is "1.5",
 * `formatFixed(12, 2)` is "12", never "1.50"/"12.00". Non-finite → "—".
 */
export function formatFixed(value: number, digits: number): string {
  if (!Number.isFinite(value)) return "—";
  return String(Number(value.toFixed(digits)));
}

/**
 * Market-scale money in the locale's own compact form (`27,91 M IDR`,
 * `$27.91B`) — market cap and volume are noise in full digits.
 */
export function formatCompact(value: number, currency: Currency): string {
  if (!Number.isFinite(value)) return "—";
  const n = new Intl.NumberFormat(currency === "IDR" ? "id-ID" : "en-US", {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
  return currency === "IDR" ? `${n} IDR` : `$${n}`;
}

/** Split total into prefix + integer + fraction + suffix for mixed-size display. */
export function formatTotalParts(
  total: number,
  currency: Currency,
): { prefix: string; int: string; frac: string; suffix: string } {
  if (!Number.isFinite(total)) return { prefix: "", int: "—", frac: "", suffix: "" };
  const parts = new Intl.NumberFormat(currency === "IDR" ? "id-ID" : "en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).formatToParts(total);
  let int = "";
  let frac = "";
  let decimal = ".";
  for (const p of parts) {
    if (p.type === "integer" || p.type === "group" || p.type === "minusSign") int += p.value;
    else if (p.type === "fraction") frac = p.value;
    else if (p.type === "decimal") decimal = p.value;
  }
  // House rule: no trailing zero decimals — Intl already omits a zero fraction.
  return {
    prefix: currency === "IDR" ? "" : "$",
    int,
    frac: frac ? `${decimal}${frac}` : "",
    suffix: currency === "IDR" ? " IDR" : "",
  };
}
