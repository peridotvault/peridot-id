import { useState } from "react";
import type { CoinHolding } from "../utils/coins";
import { formatAmount, type Currency, type Rates } from "../../../shared/data/currency";
import { priceInCurrency } from "../../../shared/data/market";
import { cn } from "../../../shared/styles/cn";

// Coin identity + the per-wallet breakdown, shared by the Home row and the coin
// detail screen: one look for a coin logo, one look for a chain/provider leg.

function IconChainBadge({ label, image }: { label: string; image?: string }) {
  const [failed, setFailed] = useState(false);
  if (image && !failed) {
    return (
      <img
        src={image}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className="absolute -bottom-0.5 -right-0.5 h-4 w-4 rounded-full border border-background bg-background object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-background bg-elevated font-sans text-[10px] font-semibold leading-none text-muted-foreground"
    >
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}

export interface CoinBadge {
  label: string;
  image?: string;
}

// Logo with initial-letter fallback (broken/offline images degrade to the letter).
// An optional chain badge sits at the bottom-right so the same token ticker on
// different chains stays visually distinct in swap/pay pickers.
export function CoinIcon({ symbol, image, className, badge }: { symbol: string; image?: string; className?: string; badge?: CoinBadge }) {
  const [failed, setFailed] = useState(false);
  const baseClass = badge ? "h-full w-full" : className;
  const content = image && !failed ? (
    <img src={image} alt="" loading="lazy" onError={() => setFailed(true)} className={cn("h-9 w-9 rounded-full", baseClass)} />
  ) : (
    <div aria-hidden className={cn("flex h-9 w-9 items-center justify-center rounded-full bg-elevated", baseClass)}>
      <span className="font-sans text-sm font-semibold text-muted-foreground">{symbol.slice(0, 1).toUpperCase()}</span>
    </div>
  );
  if (!badge) return content;
  return (
    <span className={cn("relative inline-flex h-9 w-9 shrink-0", className)}>
      {content}
      <IconChainBadge label={badge.label} image={badge.image} />
    </span>
  );
}

// One chain/provider leg under the token row: chain logo with the provider
// logo stacked on it, then "MetaMask Ethereum", its allocation and the
// balance. The row is its own box (subgrid) so both things hold at once:
// columns are shared with the header, and the rail is measured against this
// row's own height.
export function HoldingRow({
  holding: h,
  currency,
  rates,
  last,
}: {
  holding: CoinHolding;
  currency: Currency;
  rates: Rates | null;
  last: boolean;
}) {
  const value = h.valueUsd === null ? null : priceInCurrency(h.valueUsd, currency, rates);
  // Whole percent; anything under 1% reads as "<1%" (never "0%" / "0.4%").
  const share =
    h.allocation === null ? "—" : h.allocation < 0.01 ? "<1%" : `${Math.round(h.allocation * 100)}%`;
  return (
    <div className="relative col-span-full grid grid-cols-subgrid items-center gap-x-3">
      {/* Two 1px bars, no rounded corner: the last leg stops at the centre
          (no tail), every other leg runs the full height so rows join with no
          seam. The branch reaches 30px = the 48px indent minus the 18px rail. */}
      <span aria-hidden className={`absolute left-[18px] w-px bg-line ${last ? "top-0 h-1/2" : "inset-y-0"}`} />
      <span aria-hidden className="absolute left-[18px] top-1/2 h-px w-[1.875rem] bg-line" />
      <span aria-hidden />
      <div className="flex min-w-0 items-center gap-2 py-3">
        <StackedLogo base={{ label: h.chain, image: h.chainImage }} badge={{ label: h.provider, image: h.providerImage }} />
        <span className="min-w-0 truncate font-sans text-sm font-medium text-foreground">
          {h.provider} {h.chain}
        </span>
      </div>
      <span className="py-3 text-center font-sans text-sm font-medium text-foreground">{share}</span>
      <div className="flex flex-col items-end gap-0.5 py-3">
        <span className="font-sans text-sm text-foreground">{value === null ? "—" : formatAmount(value, currency)}</span>
        <span className="font-sans text-xs text-muted-foreground">{h.amount}</span>
      </div>
    </div>
  );
}

// Big logo with a small one stacked on its bottom-right (coin + chain on the
// send list, chain + wallet brand on a coin's holdings).
export function StackedLogo({
  base,
  badge,
}: {
  base: { label: string; image?: string };
  badge: { label: string; image?: string };
}) {
  const [chainFailed, setChainFailed] = useState(false);
  const [providerFailed, setProviderFailed] = useState(false);
  const chainSrc = base.image && !chainFailed ? base.image : undefined;
  const providerSrc = badge.image && !providerFailed ? badge.image : undefined;
  return (
    <span className="relative inline-flex h-8 w-8 shrink-0">
      {chainSrc ? (
        <img src={chainSrc} alt="" loading="lazy" onError={() => setChainFailed(true)} className="h-8 w-8 rounded-full" />
      ) : (
        <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-full bg-elevated font-sans text-xs font-semibold text-muted-foreground">
          {base.label.slice(0, 1).toUpperCase()}
        </span>
      )}
      {providerSrc ? (
        <img
          src={providerSrc}
          alt=""
          loading="lazy"
          onError={() => setProviderFailed(true)}
          className="absolute -bottom-0.5 -right-0.5 h-4 w-4 rounded-full border border-background bg-background"
        />
      ) : (
        <span
          aria-hidden
          className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-background bg-elevated font-sans text-xs font-semibold leading-none text-muted-foreground"
        >
          {badge.label.slice(0, 1).toUpperCase()}
        </span>
      )}
    </span>
  );
}
