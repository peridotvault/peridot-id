// Wallet activity for EVM coins: DEX trades and plain transfers, both from
// CoinGecko Onchain served by our API. The wallet never talks to a
// provider host — CI bans those URLs here, and the paid key stays on the API.
// A trade is a swap (buy/sell); a transfer is a deposit or a withdrawal.
import type { Chain } from "@peridotvault/pid-types";
import { API_BASE_URL } from "../app/config.ts";
import { cachedRead, peekCached } from "./apiCache.ts";
import { INDEXED_EVM_CHAINS, nativeCoinId } from "./evmAssets.ts";

/** Chains the API indexes for wallet trades (mainnets only). */
export const TRADE_CHAINS = ["1", "56", "8453", "42161"] as const;

const NATIVE_PLACEHOLDER = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
/** Wrapped gas coin per chain: the index reports it where the native coin moved. */
const WRAPPED_NATIVE: Record<string, string> = {
  "1": "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  "56": "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  "8453": "0x4200000000000000000000000000000000000006",
  "42161": "0x82af49447d8a07e3bd95bd0d56f35241523fbab1",
};

export interface CoinTrade {
  id: string;
  /** ms epoch. */
  at: number;
  chain: string;
  side: "buy" | "sell";
  /** Coin identity the trade moved (`evm:<coin>` or `evm:<token address>`). */
  asset: string;
  /** Decimal units, exactly as the provider reports them. */
  amount: string;
  counterAsset: string;
  counterAmount: string;
  valueUsd: number | null;
  txHash: string;
}

interface ApiTrade {
  id: string;
  chain: string;
  txHash: string;
  at: string;
  kind: "buy" | "sell";
  fromToken: string;
  fromAmount: string;
  toToken: string;
  toAmount: string;
  valueUsd: number | null;
}

/** Token address → coin identity: the gas coin merges with its chain's coin row. */
export function coinIdOf(chain: string, token: string): string {
  const address = token.toLowerCase();
  return address === NATIVE_PLACEHOLDER || address === WRAPPED_NATIVE[chain] ? nativeCoinId(chain) : `evm:${address}`;
}

/** Display label for one side of a trade: gas coins by symbol, tokens shortened. */
export function coinIdLabel(coinKey: string, fallback: string): string {
  const NATIVE_LABEL: Record<string, string> = { ethereum: "ETH", binancecoin: "BNB", monad: "MON" };
  if (!coinKey.startsWith("evm:")) return fallback;
  const id = coinKey.slice(4);
  if (!id.startsWith("0x")) return NATIVE_LABEL[id] ?? id;
  return `${id.slice(0, 6)}…${id.slice(-4)}`;
}

/** One trade becomes two rows: the bought side and the sold side. */
function expand(trades: ApiTrade[]): CoinTrade[] {
  return trades.flatMap((t) => {
    const at = Date.parse(t.at);
    if (!Number.isFinite(at)) return [];
    const bought: CoinTrade = { id: `${t.id}:buy`, at, chain: t.chain, side: "buy", asset: coinIdOf(t.chain, t.toToken), amount: t.toAmount, counterAsset: coinIdOf(t.chain, t.fromToken), counterAmount: t.fromAmount, valueUsd: t.valueUsd, txHash: t.txHash };
    const sold: CoinTrade = { id: `${t.id}:sell`, at, chain: t.chain, side: "sell", asset: coinIdOf(t.chain, t.fromToken), amount: t.fromAmount, counterAsset: coinIdOf(t.chain, t.toToken), counterAmount: t.toAmount, valueUsd: t.valueUsd, txHash: t.txHash };
    return [bought, sold];
  });
}

/** Selected chains the API can answer for, from the registry list. */
const indexed = (chains: Chain[], list: readonly string[]): string[] =>
  [...new Set(chains.filter((c) => c.namespace === "eip155").map((c) => c.reference))].filter((ref) => list.includes(ref));

/** Chains to sync for a coin. Before the registry is cached, fall back to every
 *  indexed chain: an unloaded selection must not read as "no history". */
export function activityRefs(chains: Chain[]): string[] {
  const known = [...new Set([...TRADE_CHAINS, ...TRANSFER_CHAINS])];
  const refs = indexed(chains, known);
  return refs.length ? refs : known;
}

/** DEX trades of one wallet on one chain, cached 60s (`before` walks back). */
export async function readTradePage(
  address: string,
  chain: string,
  before?: number,
): Promise<{ rows: CoinTrade[]; complete: boolean }> {
  return cachedRead(
    `evm.trades:${chain}:${address}:${before ?? 0}`,
    { ttlMs: 60_000, tier: "device", staleOnError: true },
    async () => {
      const query = `chain=${chain}${before ? `&before=${before}` : ""}`;
      const res = await fetch(`${API_BASE_URL}/v1/market/wallets/${encodeURIComponent(address)}/trades?${query}`, { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) throw new Error(`Trades HTTP ${res.status}`);
      const json = (await res.json()) as { trades?: ApiTrade[]; complete?: boolean };
      return { rows: Array.isArray(json.trades) ? expand(json.trades) : [], complete: json.complete !== false };
    },
  );
}

/** Coin detail filter: this coin only, newest first. */
export function tradesOfCoin(trades: CoinTrade[], coinKey: string): CoinTrade[] {
  return trades.filter((t) => t.asset === coinKey).sort((a, b) => b.at - a.at);
}

/** Chains the API answers transfers for (CoinGecko Onchain token movements). */
export const TRANSFER_CHAINS = INDEXED_EVM_CHAINS;

export interface ApiTransfer {
  id: string;
  chain: string;
  txHash: string;
  at: string;
  direction: "in" | "out";
  /** ERC-20 / SPL contract; the gas coin never appears in this feed. */
  token: string;
  symbol: string;
  /** Base units. */
  amount: string;
  decimals: number;
  counterparty: string;
}

/** A transfer on one coin: deposit ("in") or withdrawal ("out"). Never a trade. */
export interface CoinTransfer {
  id: string;
  /** ms epoch. */
  at: number;
  chain: string;
  direction: "in" | "out";
  asset: string;
  /** Decimal units, formatted from the chain's base units. */
  amount: string;
  txHash: string;
}

const toUnits = (amount: string, decimals: number): string => {
  const raw = BigInt(amount || "0");
  if (decimals <= 0) return raw.toString();
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
};

/** Plain transfers of one wallet on one chain, cached 60s (`before` walks back). */
export async function readTransferPage(
  address: string,
  chain: string,
  before?: number,
): Promise<{ rows: CoinTransfer[]; complete: boolean }> {
  const page = await cachedRead(
    `evm.transfers:${chain}:${address}:${before ?? 0}`,
    { ttlMs: 60_000, tier: "device", staleOnError: true },
    async () => {
      const query = `chain=${chain}${before ? `&before=${before}` : ""}`;
      const res = await fetch(`${API_BASE_URL}/v1/market/wallets/${encodeURIComponent(address)}/transfers?${query}`, { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) throw new Error(`Transfers HTTP ${res.status}`);
      const json = (await res.json()) as { transfers?: ApiTransfer[]; complete?: boolean };
      return { rows: Array.isArray(json.transfers) ? expandTransfers(json.transfers) : [], complete: json.complete !== false };
    },
  );
  return page;
}

/** One transfer row per movement; token units stay decimal so the UI can print them. */
export function expandTransfers(rows: ApiTransfer[]): CoinTransfer[] {
  return rows.flatMap((t) => {
    const at = Date.parse(t.at);
    if (!Number.isFinite(at)) return [];
    return [{
      id: t.id,
      at,
      chain: t.chain,
      direction: t.direction,
      asset: `evm:${t.token.toLowerCase()}`,
      amount: toUnits(t.amount, t.decimals),
      txHash: t.txHash,
    }];
  });
}

/** Coin detail filter: this coin only, newest first. */
export function transfersOfCoin(rows: CoinTransfer[], coinKey: string): CoinTransfer[] {
  return rows.filter((t) => t.asset === coinKey).sort((a, b) => b.at - a.at);
}

/** Everything saved for one wallet on one chain. */
export interface SavedActivity {
  trades: CoinTrade[];
  /** False = older trades for this wallet are still unread. */
  tradesComplete: boolean;
  transfers: CoinTransfer[];
  /** False = older transfers for this wallet are still unread. */
  complete: boolean;
}

// v2 drops rows written while a chain index was still a transfer source: the
// feed is token movements only now, so a stored gas-coin row must not survive.
const STORAGE_VERSION = 2;
/** Cap per token, not per wallet: 1000 buys and 1000 sells (transfers: 1000). */
const MAX_PER_TOKEN = 1000;
/** One key still has to fit the ~5MB local quota; tokens share it. */
const MAX_BYTES = 2_500_000;
const EMPTY: SavedActivity = { trades: [], tradesComplete: false, transfers: [], complete: true };
const storageKey = (chain: string, address: string): string =>
  `pid_evm_activity:v${STORAGE_VERSION}:${chain}:${address.toLowerCase()}`;

/**
 * Saved activity is keyed by chain + address, never by PID, and lives in
 * localStorage: it survives reloads and logout by design (public chain data,
 * no session material). A read that fails never erases what is already stored.
 */
export function loadActivity(chain: string, address: string): SavedActivity {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey(chain, address));
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<SavedActivity>;
    return {
      trades: Array.isArray(parsed.trades) ? parsed.trades : [],
      // Missing flag = unknown past, so the next sync walks one window back.
      tradesComplete: parsed.tradesComplete === true,
      transfers: Array.isArray(parsed.transfers) ? parsed.transfers : [],
      complete: parsed.complete !== false,
    };
  } catch {
    return { ...EMPTY };
  }
}

export function saveActivity(chain: string, address: string, value: SavedActivity): void {
  // Capped per token (1000 buys + 1000 sells, 1000 transfers), so a busy token
  // cannot evict another token's rows from this wallet's bucket.
  let trades = trimPerToken(value.trades, (r) => `${r.asset}:${r.side}`);
  let transfers = trimPerToken(value.transfers, (r) => r.asset);
  const half = <T>(rows: T[]): T[] => rows.slice(0, Math.ceil(rows.length / 2));
  const persisted = (): string => JSON.stringify({ trades, tradesComplete: value.tradesComplete, transfers, complete: value.complete });
  let json = persisted();
  // Every token shares one key, so many of them can still outgrow the quota.
  for (let guard = 0; json.length > MAX_BYTES && guard < 10 && trades.length + transfers.length > 0; guard++) {
    trades = half(trades);
    transfers = half(transfers);
    json = persisted();
  }
  try {
    globalThis.localStorage?.setItem(storageKey(chain, address), json);
  } catch {
    // quota or private mode: keep working from the API, just do not persist
  }
}

/** Newest-first merge, one row per id (the per-token cap lives in saveActivity). */
const mergeRows = <T extends { id: string; at: number }>(base: T[], incoming: T[]): T[] => {
  const byId = new Map<string, T>();
  for (const row of [...base, ...incoming]) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => b.at - a.at);
};

/** Newest MAX_PER_TOKEN rows per bucket; input must be newest-first. */
const trimPerToken = <T>(rows: T[], bucket: (row: T) => string): T[] => {
  const seen = new Map<string, number>();
  return rows.filter((row) => {
    const key = bucket(row);
    const n = seen.get(key) ?? 0;
    if (n >= MAX_PER_TOKEN) return false;
    seen.set(key, n + 1);
    return true;
  });
};

/**
 * One sync round for one wallet on one chain: the tail (new trades/transfers
 * since last time) plus, while the past is unfinished, one chunk further back.
 * Called on every coin open, so a history from 2021 fills in over several opens
 * and afterwards costs a single newest-page read.
 */
export async function syncActivity(address: string, chain: string): Promise<SavedActivity> {
  const saved = loadActivity(chain, address);
  // Each feed walks its own past: a finished feed reads only its newest page.
  const tradeBefore = saved.tradesComplete ? undefined : saved.trades[saved.trades.length - 1]?.at;
  const transferBefore = saved.complete ? undefined : saved.transfers[saved.transfers.length - 1]?.at;
  // A chain neither feed indexes has no page to read: do not ask for one.
  const indexed = (TRANSFER_CHAINS as readonly string[]).includes(chain);
  const [tradePage, transferPage] = await Promise.all([
    readTradePage(address, chain, tradeBefore).catch(() => null),
    indexed ? readTransferPage(address, chain, transferBefore).catch(() => null) : Promise.resolve(null),
  ]);
  const next: SavedActivity = {
    trades: mergeRows(saved.trades, tradePage?.rows ?? []),
    tradesComplete: tradePage ? tradePage.complete : saved.tradesComplete,
    transfers: mergeRows(saved.transfers, transferPage?.rows ?? []),
    complete: transferPage ? transferPage.complete : saved.complete,
  };
  saveActivity(chain, address, next);
  return next;
}

/** Saved buys/sells + transfers of one coin, straight from localStorage (no network). */
export function savedCoin(coinKey: string, chains: Chain[]): { trades: CoinTrade[]; transfers: CoinTransfer[] } {
  const linked = peekCached<{ namespace: string; address: string }[]>("auth.wallets") ?? [];
  const addresses = (Array.isArray(linked) ? linked : []).filter((w) => w.namespace === "evm").map((w) => w.address);
  const trades: CoinTrade[] = [];
  const transfers: CoinTransfer[] = [];
  for (const address of addresses) {
    for (const chain of activityRefs(chains)) {
      const saved = loadActivity(chain, address);
      trades.push(...saved.trades);
      transfers.push(...saved.transfers);
    }
  }
  return { trades: tradesOfCoin(trades, coinKey), transfers: transfersOfCoin(transfers, coinKey) };
}
