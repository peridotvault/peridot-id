// Shared Send-style building blocks for the Swap screen (Solana + EVM).
// Same amount/selector rhythm as SendDrawer + Send list: one big editable
// number, the token row underneath, tap-to-pick token; nothing hidden in a
// second modal.
import { useState, type ReactNode } from "react";
import { NumberField } from "../../../shared/components/ui/NumberField";
import { Pressable } from "../../../shared/components/ui/Pressable";
import { Card } from "../../../shared/components/ui/Card";
import { StackedLogo } from "./CoinHoldings";
import { ChevronDown } from "../../../shared/components/icons";
import type { CoinBadge } from "./CoinHoldings";
import { cn } from "../../../shared/styles/cn";
import { swapRouteBrands, type SwapBrand } from "../../../shared/data/swap";

export interface SwapTokenSummary {
  symbol: string;
  name?: string;
  image?: string;
}

/** Token row: stacked logo + symbol + balance/meta + chevron (opens picker). */
export function SwapTokenSelector({
  token,
  badge,
  meta,
  label,
  onPress,
  disabled,
  selected,
}: {
  token: SwapTokenSummary | null;
  badge?: CoinBadge;
  meta?: string;
  /** Fallback text when no token is selected. */
  label: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={token ? `${label}, ${token.symbol}` : label}
      accessibilityState={{ disabled, selected }}
      className="min-w-0 flex-1 rounded-md"
    >
      <div
        className={cn(
          "flex min-w-0 items-center gap-3 rounded-md px-1 py-1 text-left",
          !disabled && "hover:bg-hover",
          disabled && "opacity-60",
        )}
      >
        <StackedLogo
          base={{ label: token?.symbol ?? "?", image: token?.image }}
          badge={badge ?? { label: "" }}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-sans text-base font-semibold text-foreground">
            {token?.symbol ?? label}
          </span>
          <span className="truncate font-sans text-xs tabular-nums text-muted-foreground">
            {meta ?? token?.name ?? ""}
          </span>
        </div>
        <ChevronDown size={18} aria-hidden="true" className="shrink-0 text-muted-foreground" />
      </div>
    </Pressable>
  );
}

/** Big editable amount block matching SendDrawer's "You're sending" card. */
export function SwapAmountField({
  id,
  label,
  value,
  onChangeText,
  symbol,
  decimals,
  editable,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  symbol: string;
  decimals: number;
  editable: boolean;
  children?: ReactNode;
}) {
  return (
    <Card className={cn("flex flex-col gap-3 p-4 focus-within:border-foreground", !editable && "opacity-70")}>
      <span className="font-sans text-sm text-muted-foreground">{label}</span>
      <label htmlFor={id} className="flex cursor-text items-baseline gap-2">
        <NumberField
          id={id}
          name={`pid-${id}`}
          autoComplete="off"
          autoCorrect={false}
          data-form-type="other"
          data-1p-ignore
          data-lpignore="true"
          aria-label={`${label} (${symbol})`}
          value={value}
          onChangeText={onChangeText}
          decimals={Math.min(decimals, 9)}
          placeholder="0"
          editable={editable}
          className={cn(
            "w-auto min-w-0 field-sizing-content border-0 bg-transparent px-0 py-0 font-sans text-5xl font-semibold leading-none tabular-nums outline-none! [--placeholder:var(--color-foreground)]",
            !editable && "text-muted-foreground",
          )}
        />
        <span className="font-sans text-5xl font-semibold leading-none text-muted-foreground">{symbol}</span>
      </label>
      {children}
    </Card>
  );
}

/** Read-only receive block (same card rhythm as the sell block). */
export function SwapReceiveCard({
  label,
  value,
  symbol,
  children,
}: {
  label: string;
  value: string;
  symbol: string;
  children?: ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-3 p-4">
      <span className="font-sans text-sm text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate font-sans text-5xl font-semibold leading-none tabular-nums text-foreground">
          {value}
        </span>
        <span className="shrink-0 font-sans text-5xl font-semibold leading-none text-muted-foreground">
          {symbol}
        </span>
      </div>
      {children}
    </Card>
  );
}

/** One quote row (fee, minimum received, provider, route, price impact). */
export function SwapSummaryRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="shrink-0 font-sans text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words text-right font-sans text-sm tabular-nums text-foreground">{value}</span>
    </div>
  );
}

/** Provider/DEX pill with its logo (falls back to the plain label). */
export function SwapBrandBadge({ brand }: { brand: SwapBrand }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-elevated px-2 py-0.5 font-sans text-xs font-medium text-foreground">
      {brand.logo && !failed && (
        <img
          src={brand.logo}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-4 w-4 shrink-0 rounded-md object-contain"
        />
      )}
      <span className="whitespace-nowrap">{brand.label}</span>
    </span>
  );
}

/** Route DEX pills (PancakeSwap, Uniswap, Raydium, ...) with logos. */
export function SwapRouteBadges({ labels }: { labels: readonly string[] }) {
  const brands = swapRouteBrands(labels);
  if (brands.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap justify-end gap-1">
      {brands.map((brand) => (
        <SwapBrandBadge key={brand.key} brand={brand} />
      ))}
    </span>
  );
}

/** Quote details panel: same spacing as Send's review panel. */
export function SwapQuoteCard({ children }: { children: ReactNode }) {
  return <Card className="flex flex-col gap-2 p-4">{children}</Card>;
}

/** Small Max/percent chip (matches SendDrawer's Max button). */
export function SwapChip({
  children,
  onPress,
  accessibilityLabel,
  disabled,
}: {
  children: ReactNode;
  onPress: () => void;
  accessibilityLabel: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      className="rounded-md"
    >
      <span
        className={cn(
          "flex items-center rounded-md border px-2.5 py-1 font-sans text-xs font-medium",
          disabled
            ? "border-line text-muted-foreground"
            : "border-border text-foreground hover:bg-hover",
        )}
      >
        {children}
      </span>
    </Pressable>
  );
}
