// Wallet activity for EVM coins: DEX trades and plain transfers, both from
// CoinGecko Onchain served by our API. The wallet never talks to a
// provider host — CI bans those URLs here, and the paid key stays on the API.
// A trade is a swap (buy/sell); a transfer is a deposit or a withdrawal.
import type { Chain } from "@peridotvault/pid-types";
import { API_BASE_URL } from "../../../shared/app/config.ts";
import { cachedRead, peekCached } from "../../../shared/data/apiCache.ts";
import { pidDb, type ActivityRow } from "../../../shared/data/db.ts";
import { INDEXED_EVM_CHAINS, nativeCoinId } from "./evmAssets.ts";

/** Chains the API indexes for wallet trades (mainnets only). */
export const TRADE_CHAINS = ["1", "56", "8453", "42161"] as const;

/**
 * Per-chain block explorer for the activity drawer ("View on BscScan"). Only
 * the indexed mains have one; an unknown chain shows no link rather than a
 * dead one.
 */
export const EVM_EXPLORERS: Record<string, { explorer: string; txUrl: string }> = {
  "1": { explorer: "Etherscan", txUrl: "https://etherscan.io/tx/" },
  "56": { explorer: "BscScan", txUrl: "https://bscscan.com/tx/" },
  "8453": { explorer: "BaseScan", txUrl: "https://basescan.org/tx/" },
  "42161": { explorer: "Arbiscan", txUrl: "https://arbiscan.io/tx/" },
};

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
  /** Pool's DEX id as the index reports it ("uniswap_v3"); null when none. */
  dex: string | null;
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
  dex?: string | null;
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
    const bought: CoinTrade = { id: `${t.id}:buy`, at, chain: t.chain, side: "buy", asset: coinIdOf(t.chain, t.toToken), amount: t.toAmount, counterAsset: coinIdOf(t.chain, t.fromToken), counterAmount: t.fromAmount, valueUsd: t.valueUsd, txHash: t.txHash, dex: t.dex ?? null };
    const sold: CoinTrade = { id: `${t.id}:sell`, at, chain: t.chain, side: "sell", asset: coinIdOf(t.chain, t.fromToken), amount: t.fromAmount, counterAsset: coinIdOf(t.chain, t.toToken), counterAmount: t.toAmount, valueUsd: t.valueUsd, txHash: t.txHash, dex: t.dex ?? null };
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
  /** The other side of the movement (sender for "in", recipient for "out"). */
  counterparty: string;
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
      counterparty: t.counterparty ?? "",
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

// One row per trade/transfer plus one `sync` row per scope carrying the
// completeness flags, in IndexedDB (Dexie `activity`). No byte cap: a busy
// wallet shares no quota with the rest of the origin any more.
//
// v2 drops rows written while a chain index was still a transfer source: the
// feed is token movements only now, so a stored gas-coin row must not survive.
const STORAGE_VERSION = 2;
/** Cap per token, not per wallet: 1000 buys and 1000 sells (transfers: 1000). */
const MAX_PER_TOKEN = 1000;
const EMPTY: SavedActivity = { trades: [], tradesComplete: false, transfers: [], complete: true };
/** Pre-Dexie key: read once per scope on the first load, then deleted. */
const legacyKey = (chain: string, address: string): string =>
  `pid_evm_activity:v${STORAGE_VERSION}:${chain}:${address.toLowerCase()}`;
const scopeOf = (chain: string, address: string): string =>
  `activity:v${STORAGE_VERSION}:${chain}:${address.toLowerCase()}`;
/** Discriminated so trades, transfers and the flags share one scope. */
type StoredRow =
  | { kind: "trade"; row: CoinTrade }
  | { kind: "transfer"; row: CoinTransfer }
  | { kind: "sync"; tradesComplete: boolean; complete: boolean };
const memory = new Map<string, SavedActivity>();
const failed = new Set<string>();

const newest = <T extends { at: number }>(rows: T[]): T[] => rows.sort((a, b) => b.at - a.at);

function readLegacy(chain: string, address: string): SavedActivity | null {
  try {
    const raw = globalThis.localStorage?.getItem(legacyKey(chain, address));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedActivity>;
    return {
      trades: Array.isArray(parsed.trades) ? parsed.trades : [],
      // Missing flag = unknown past, so the next sync walks one window back.
      tradesComplete: parsed.tradesComplete === true,
      transfers: Array.isArray(parsed.transfers) ? parsed.transfers : [],
      complete: parsed.complete !== false,
    };
  } catch {
    return null;
  }
}

function removeLegacy(chain: string, address: string): void {
  try {
    globalThis.localStorage?.removeItem(legacyKey(chain, address));
  } catch {
    // private mode: the key was never readable either
  }
}

/**
 * Saved activity is keyed by chain + address, never by PID: it survives
 * reloads and logout by design (public chain data, no session material). A
 * read that fails never erases what is already stored.
 */
export async function loadActivity(chain: string, address: string): Promise<SavedActivity> {
  const scope = scopeOf(chain, address);
  const hit = memory.get(scope);
  if (hit) return hit;
  const db = failed.has(scope) ? null : pidDb();
  if (db) {
    try {
      const rows = await db.activity.where("scope").equals(scope).toArray();
      if (rows.length > 0) {
        const stored = rows.map((r) => r.value as StoredRow);
        const saved: SavedActivity = {
          trades: newest(stored.flatMap((v) => (v.kind === "trade" ? [v.row] : []))),
          transfers: newest(stored.flatMap((v) => (v.kind === "transfer" ? [v.row] : []))),
          tradesComplete: stored.some((v) => v.kind === "sync" && v.tradesComplete),
          complete: stored.every((v) => v.kind !== "sync" || v.complete),
        };
        memory.set(scope, saved);
        return saved;
      }
      // Rows from the pre-Dexie store move here on the first read of a scope.
      const legacy = readLegacy(chain, address);
      if (legacy) {
        memory.set(scope, legacy);
        await saveActivity(chain, address, legacy);
        removeLegacy(chain, address);
        return legacy;
      }
    } catch {
      failed.add(scope);
    }
  }
  const empty = { ...EMPTY };
  memory.set(scope, empty);
  return empty;
}

export async function saveActivity(chain: string, address: string, value: SavedActivity): Promise<void> {
  // Capped per token (1000 buys + 1000 sells, 1000 transfers), so a busy token
  // cannot evict another token's rows from this wallet's bucket.
  const trades = trimPerToken(newest([...value.trades]), (r) => `${r.asset}:${r.side}`);
  const transfers = trimPerToken(newest([...value.transfers]), (r) => r.asset);
  const scope = scopeOf(chain, address);
  memory.set(scope, { trades, tradesComplete: value.tradesComplete, transfers, complete: value.complete });
  const db = pidDb();
  if (!db || failed.has(scope)) return;
  const rows: ActivityRow[] = [
    ...trades.map((row) => ({ scope, id: row.id, value: { kind: "trade", row } })),
    ...transfers.map((row) => ({ scope, id: row.id, value: { kind: "transfer", row } })),
    { scope, id: "sync", value: { kind: "sync", tradesComplete: value.tradesComplete, complete: value.complete } },
  ];
  try {
    // shortcut: the whole scope is rewritten per sync (≤3k rows, one atomic
    // transaction); switch to incremental puts if a profile shows it hot.
    await db.transaction("rw", db.activity, async () => {
      await db.activity.where("scope").equals(scope).delete();
      await db.activity.bulkPut(rows);
    });
  } catch {
    failed.add(scope);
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
  const saved = await loadActivity(chain, address);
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
  await saveActivity(chain, address, next);
  return next;
}

/** Saved buys/sells + transfers of one coin, straight from storage (no network). */
export async function savedCoin(coinKey: string, chains: Chain[]): Promise<{ trades: CoinTrade[]; transfers: CoinTransfer[] }> {
  const linked = peekCached<{ namespace: string; address: string }[]>("auth.wallets") ?? [];
  const addresses = (Array.isArray(linked) ? linked : []).filter((w) => w.namespace === "evm").map((w) => w.address);
  const trades: CoinTrade[] = [];
  const transfers: CoinTransfer[] = [];
  for (const address of addresses) {
    // Sequential on purpose: the first scope of each chain+address warms the
    // memory mirror, so every later read is a map hit.
    for (const chain of activityRefs(chains)) {
      const saved = await loadActivity(chain, address);
      trades.push(...saved.trades);
      transfers.push(...saved.transfers);
    }
  }
  return { trades: tradesOfCoin(trades, coinKey), transfers: transfersOfCoin(transfers, coinKey) };
}
