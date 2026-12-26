// Who can send what: the smart account plus every linked wallet that actually
// holds something in Home's portfolio. A tab is a provider, its `match`
// selects that provider's legs out of the shared coin list.
import { walletBrandIcon, walletBrandLabel } from "../../../shared/data/walletBrand.ts";
import { fmtBalance, type Coin, type CoinHolding } from "./coins.ts";

/** Home tags the smart account's legs with this label. */
export const PERIDOT_LABEL = "PeridotID";

export interface SendProvider {
  key: string;
  label: string;
  image?: string;
  /** Who signs: the passkey smart account, or an injected wallet's namespace. */
  kind: "peridot" | "solana" | "evm";
  /** Linked wallet address (external kinds only). */
  address?: string;
  /** Linked wallet brand ("phantom" | "metamask"); null when legacy/unknown. */
  providerCode?: string | null;
  match: (holding: CoinHolding) => boolean;
}

/** The shape of a linked wallet this module needs (`LinkedWallet` compatible). */
export interface LinkedWalletRef {
  namespace: "solana" | "evm";
  address: string;
  providerCode?: string | null;
  providerName?: string | null;
}

const namespaceOf = (h: CoinHolding): "solana" | "evm" => (h.mint.startsWith("eip155:") ? "evm" : "solana");

/** USD a provider's legs are worth; unpriced legs count as 0. */
const valueOf = (legs: CoinHolding[]) => legs.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);

/**
 * Send tabs: the smart account plus every linked wallet. A linked wallet keeps
 * its tab even when Home's source picker hides its legs — the send screen's
 * empty state tells the user to switch the picker, but the provider must be
 * pickable. Biggest balance sits leftmost (the default tab).
 */
export function buildSendProviders(coins: Coin[], wallets: LinkedWalletRef[]): SendProvider[] {
  const legs = coins.flatMap((c) => c.holdings);
  const providers: SendProvider[] = [
    {
      key: "peridot",
      label: PERIDOT_LABEL,
      kind: "peridot",
      match: (h) => h.provider === PERIDOT_LABEL,
    },
  ];
  for (const wallet of wallets) {
    const label = walletBrandLabel(wallet.providerCode, wallet.namespace, wallet.providerName);
    providers.push({
      key: `${wallet.namespace}:${wallet.address}`,
      label,
      image: walletBrandIcon(wallet.providerCode),
      kind: wallet.namespace,
      address: wallet.address,
      providerCode: wallet.providerCode ?? null,
      // shortcut: a leg carries the brand label, not the address, so two wallets
      // of one brand share a tab. Add the address to AssetHolding when one
      // identity can link two wallets of the same brand.
      match: (h) => h.provider === label && namespaceOf(h) === wallet.namespace,
    });
  }
  // Biggest balance on the left: the first tab is the default, so the provider
  // holding the most value opens the screen.
  return providers.sort((a, b) => valueOf(legs.filter(b.match)) - valueOf(legs.filter(a.match)));
}

/**
 * The token rows behind one provider tab. One row per chain leg: a send always
 * leaves from a single chain, so a merged coin row (ETH on Base + Arbitrum)
 * would hide which balance the transfer actually draws on.
 */
export interface SendToken {
  /** Row id = coin + leg (the same coin can sit on two chains). */
  key: string;
  symbol: string;
  name: string;
  image?: string;
  decimals: number;
  /** Base units available on this leg. */
  raw: string;
  /** The same amount, grouped for display. */
  amount: string;
  /** Chain-qualified mint of the leg (`solana:SOL`, an SPL mint, `eip155:<ref>[:<contract>]`). */
  mint: string;
  chain: string;
  chainImage?: string;
  /** USD per whole token; undefined when no market data. */
  priceUsd?: number;
  /** USD value of this leg; null when unpriced (sorts last). */
  valueUsd: number | null;
}

/** One leg of a coin as a send row (a send leaves a single chain). */
export function sendTokenOf(coin: Coin, holding: CoinHolding): SendToken {
  return {
    key: `${coin.key}:${holding.key}`,
    symbol: coin.symbol,
    name: coin.name,
    image: coin.image,
    decimals: holding.decimals,
    raw: holding.raw,
    amount: fmtBalance(holding.raw, holding.decimals),
    mint: holding.mint,
    chain: holding.chain,
    chainImage: holding.chainImage,
    priceUsd: coin.priceUsd,
    valueUsd: holding.valueUsd,
  };
}

/** One coin's sendable legs (provider + token), biggest value first. */
export function sendCandidatesFor(coin: Coin, providers: SendProvider[]): { provider: SendProvider; token: SendToken }[] {
  return coin.holdings
    .flatMap((holding) =>
      providers.filter((p) => p.match(holding)).map((provider) => ({ provider, token: sendTokenOf(coin, holding) })),
    )
    .sort((a, b) => (b.token.valueUsd ?? -1) - (a.token.valueUsd ?? -1));
}

export function sendTokensFor(coins: Coin[], match: (holding: CoinHolding) => boolean): SendToken[] {
  const rows = coins.flatMap((coin) => coin.holdings.filter(match).map((holding) => sendTokenOf(coin, holding)));
  // Largest value first, unpriced rows last (Home's order).
  return rows.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
}

/** Provider tab that can actually pay with `mint` (largest balance), or null. */
export function bestProviderForMint<
  T extends { provider: { key: string }; pay: Array<{ mint: string; raw: string }> },
>(choices: readonly T[], mint: string): string | null {
  let best: { key: string; raw: bigint } | null = null;
  for (const choice of choices) {
    const token = choice.pay.find((o) => o.mint === mint);
    if (!token) continue;
    let raw = 0n;
    try { raw = BigInt(token.raw); } catch { continue; }
    if (raw <= 0n) continue;
    if (!best || raw > best.raw) best = { key: choice.provider.key, raw };
  }
  return best?.key ?? null;
}
