// Tiered read cache for wallet API reads (per-IP 300/min budget).
//
// Memory alone dies on every full reload, and a reload is the most expensive
// wallet event (~15 requests cold). So reads persist one tier down:
//
//   memory (hot, per mount) → IndexedDB (Dexie, table `cache`: survives reload,
//   and for `session` rows only while the same tab lives) → same table with
//   tier `local` for public slow-moving data, or `device` for display reads
//   that must still render with no network (balances, profile, activity).
//
// `peekCached` stays synchronous, so the very first paint can show the previous
// balance: `hydrateCache()` warms memory from IndexedDB once at boot, before
// React renders.
//
// What NEVER goes in any tier: auth material (httpOnly cookies stay the only
// session carrier), secrets, private keys. Storage is readable by any script
// on this origin, so only display-grade data is persisted — and every row
// carries its own timestamp + the module's CACHE_VERSION, so stale rows
// and post-deploy shape changes self-expire instead of poisoning reads.
//
// `device` rows are the offline tier: they outlive the tab (an installed app
// is reopened, not reloaded) but stay keyed by the verified PID and are
// dropped by `clearApiCache()` on logout / account switch, so one identity's
// balances are never readable under another. Reads that use them pass
// `staleOnError`, because serving the last saved number is the whole point.
//
// SDK convention: failures come back as `{ statusCode }` objects, not throws.
// Those are never cached, so an error state can't stick for a whole TTL.
//
// Cross-tab: logout / account switch / network switch broadcast over a
// BroadcastChannel so a second tab drops the same keys. A tab that changed
// accounts in another tab falls back to a fresh read (fail-open to network,
// never to another account's rows).
//
// Network scoping: every key lives under the ACTIVE network mode, so a cached
// Mainnet read can never satisfy a Testnet one (or the reverse). Switching
// modes in place re-scopes the store (switchCacheNetwork) and KEEPS the other
// network's rows — each mode has its own.

import { readBootNetworkMode, type NetworkMode } from "../app/bootMode.ts";
import { pidDb, type CacheRow } from "./db.ts";
import { rememberLastAccount } from "./lastAccount.ts";

/** Current network namespace (follows an in-place mode switch). */
const cacheNetwork = (): NetworkMode => readBootNetworkMode();
const cachePrefix = (): string => `pid_cache_v${CACHE_VERSION}:${cacheNetwork()}:`;

type Tier = "memory" | "session" | "local" | "device";

interface CachedOptions<T = unknown> {
  /** Freshness window. Money reads use a short coalesce window (dedupes the
   * StrictMode double-fire); slow reads use a real TTL. */
  ttlMs: number;
  /** Where the entry may persist. Defaults to memory-only (current money). */
  tier?: Tier;
  /** Serve the last stored value when `fn` rejects (market reads: a provider
   * outage must not blank the numbers). Still rethrows with no stored value,
   * so a cold failure is never mistaken for data. */
  staleOnError?: boolean;
  /** Stale provider responses remain displayable without renewing freshness. */
  shouldCache?: (value: T) => boolean;
}

type Entry = { at: number; value: unknown; v: number };

/** Bump when a cached shape changes — old entries are ignored, not migrated. */
export const CACHE_VERSION = 3;
/** Boot network prefix (kept for existing callers/tests; internal reads use
 *  the active mode's prefix via scoped()). */
export const CACHE_PREFIX = cachePrefix();
/** Rows older than this are pruned on boot; TTL still decides freshness. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Device-tier rows kept for explore search/feed queries (arbitrary `q` values
 *  would otherwise grow without bound). */
const EXPLORE_ROW_CAP = 40;
const publicKey = (key: string) => key.startsWith("market.") || key.startsWith("market:");
let generation = 0;
const versions = new Map<string, number>();
const CHANNEL = `pid_cache_v${CACHE_VERSION}`;

/** Namespaced key: the caller's name only ever addresses this network. */
const identityStorageKey = (): string => `pid_cache_identity:${cacheNetwork()}`;
const readStoredIdentity = (): string => {
  try {
    return window.localStorage.getItem(identityStorageKey()) ?? "anonymous";
  } catch {
    return "anonymous";
  }
};
let identity = typeof window === "undefined" ? "anonymous" : readStoredIdentity();
/** PID whose rows this device holds; null while signed out. */
export const cachedIdentity = (): string | null => (identity === "anonymous" ? null : identity);
export const cacheStorageKey = (key: string): string => cachePrefix() + (publicKey(key) ? key : `user:${identity}:${key}`);
const scoped = cacheStorageKey;
export function setCacheIdentity(pid: string): void {
  rememberLastAccount(pid);
  if (identity === pid) return;
  clearApiCache();
  identity = pid;
  try {
    window.localStorage.setItem(identityStorageKey(), pid);
  } catch {
    /* private mode — this load still scopes reads to the pid */
  }
}

/**
 * In-place network-mode switch: drop in-memory reads + in-flight slots and
 * re-read the identity for the new mode's namespace. Rows of both networks
 * stay in IndexedDB under their own prefixes; bumping generation makes any
 * still-pending read of the old mode fail as a scope change so it can never
 * write into the new namespace.
 */
export function switchCacheNetwork(): void {
  generation++;
  store.clear();
  inflight.clear();
  emitReset();
  // One identity spans both networks (testnet proxies identity to mainnet):
  // keep the active verified PID instead of trusting another network's stored
  // key, which may predate an account switch, and register it under the new
  // network's key so rows stay scoped to the signed-in account.
  if (identity !== "anonymous") {
    try {
      window.localStorage.setItem(identityStorageKey(), identity);
    } catch {
      /* private mode — in-memory scope stands */
    }
  }
}

const store = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();

const isErrorShaped = (v: unknown): boolean =>
  typeof v === "object" && v !== null && "statusCode" in (v as Record<string, unknown>);

// Per-tab id: `session` rows must die with the tab, and IndexedDB has no such
// lifetime. sessionStorage holds only this opaque id (not data) across reloads.
const TAB_KEY = "pid_tab";

function tabId(): string {
  if (typeof window === "undefined") return "ssr";
  try {
    const existing = window.sessionStorage.getItem(TAB_KEY);
    if (existing) return existing;
    const id = Math.random().toString(36).slice(2);
    window.sessionStorage.setItem(TAB_KEY, id);
    return id;
  } catch {
    return "no-tab";
  }
}

const TAB = tabId();

function rowFor(key: string, tier: "session" | "local" | "device", value: unknown): CacheRow {
  return {
    key: scoped(key),
    at: Date.now(),
    v: CACHE_VERSION,
    value,
    tier,
    tab: tier === "session" ? TAB : null,
  };
}

/** A row this tab may use: this network, this cache shape, and either this tab,
 *  this device (`device`) or everyone (`local`). */
function usable(row: CacheRow | undefined): row is CacheRow {
  return !!row && row.v === CACHE_VERSION && (row.tier !== "session" || row.tab === TAB);
}

async function readRow(key: string): Promise<CacheRow | null> {
  try {
    const row = await pidDb()?.cache.get(scoped(key));
    return usable(row) ? row : null;
  } catch {
    return null;
  }
}

function writeRow(key: string, tier: Tier, value: unknown): void {
  if (tier === "memory") return;
  void pidDb()
    ?.cache.put(rowFor(key, tier, value))
    .then(() => pruneDeviceRows(key))
    .catch(() => undefined);
}

/** Keep the device-tier explore rows bounded (oldest evicted first). */
async function pruneDeviceRows(key: string): Promise<void> {
  if (!key.startsWith("explore:")) return;
  try {
    const db = pidDb();
    if (!db) return;
    const rows = await db.cache.where("key").startsWith(scoped("explore:")).toArray();
    if (rows.length <= EXPLORE_ROW_CAP) return;
    rows.sort((a, b) => a.at - b.at);
    await db.cache.bulkDelete(rows.slice(0, rows.length - EXPLORE_ROW_CAP).map((r) => r.key));
  } catch {
    /* best-effort prune */
  }
}

function dropRow(key: string): void {
  void pidDb()
    ?.cache.delete(scoped(key))
    .catch(() => undefined);
}

function dropAllRows(): void {
  const prefix = cachePrefix();
  void pidDb()
    ?.cache.where("key").startsWith(prefix).filter((r) => !publicKey(r.key.slice(prefix.length))).delete()
    .catch(() => undefined);
}

/** Warm memory from IndexedDB so `peekCached` can paint the first frame. */
export async function hydrateCache(): Promise<void> {
  try {
    const db = pidDb();
    if (!db) return;
    const prefix = cachePrefix();
    const rows = await db.cache.where("key").startsWith(prefix).toArray();
    const cutoff = Date.now() - MAX_AGE_MS;
    const doomed: string[] = [];
    for (const row of rows) {
      if (row.v !== CACHE_VERSION || row.at < cutoff) doomed.push(row.key);
      else if (usable(row) && (publicKey(row.key.slice(prefix.length)) || row.key.startsWith(`${prefix}user:${identity}:`))) store.set(row.key, { at: row.at, value: row.value, v: row.v });
    }
    if (doomed.length > 0) await db.cache.bulkDelete(doomed);
  } catch {
    // No IndexedDB: memory-only cache, same behavior as a cold tab.
  }
}

/** Per-document id: BroadcastChannel echoes a message to other channel instances
 *  in the same document, so the listener must drop its own sends (an echo would
 *  bump a key version mid-refetch and surface "Cache scope changed"). */
const SENDER = Math.random().toString(36).slice(2);

type InvalidateMessage =
  | { type: "all"; from?: string }
  | { type: "key"; key: string; from?: string }
  | { type: "prefix"; prefix: string; from?: string };

/** Broadcast a drop to other tabs. */
function broadcastInvalidate(message: InvalidateMessage): void {
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(message);
    channel.close();
  } catch {
    // No BroadcastChannel — same-tab behavior is unaffected.
  }
}

if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (e: MessageEvent<InvalidateMessage>) => {
    const msg = e.data;
    if (!msg || msg.from === SENDER) return;
    if (msg.type === "all") clearPrivate(false);
    else if (msg.type === "key") dropKeyLocal(msg.key);
    else if (msg.type === "prefix") invalidatePrefixLocal(msg.prefix);
  };
}

/** Scope-change listeners (wallet-level caches layered on top of apiCache). */
const resetListeners = new Set<() => void>();
export function onCacheReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}
function emitReset(): void {
  for (const listener of [...resetListeners]) {
    try {
      listener();
    } catch {
      /* a dead subscriber must not break the cache reset */
    }
  }
}

function dropKeyLocal(key: string): void {
  versions.set(key, (versions.get(key) ?? 0) + 1);
  const sk = scoped(key);
  store.delete(sk);
  inflight.delete(sk);
  dropRow(key);
}

function invalidatePrefixLocal(prefix: string): void {
  const skPrefix = scoped(prefix);
  const base = scoped("");
  const netPrefix = cachePrefix();
  const logical = (sk: string): string => (sk.startsWith(base) ? sk.slice(base.length) : sk.startsWith(netPrefix) ? sk.slice(netPrefix.length) : sk);
  for (const sk of [...store.keys()]) {
    if (!sk.startsWith(skPrefix)) continue;
    const key = logical(sk);
    versions.set(key, (versions.get(key) ?? 0) + 1);
    store.delete(sk);
  }
  for (const sk of [...inflight.keys()]) {
    if (!sk.startsWith(skPrefix)) continue;
    const key = logical(sk);
    versions.set(key, (versions.get(key) ?? 0) + 1);
    inflight.delete(sk);
  }
  for (const key of [...versions.keys()]) {
    if (key.startsWith(prefix)) versions.set(key, (versions.get(key) ?? 0) + 1);
  }
  void pidDb()
    ?.cache.where("key").startsWith(skPrefix).delete()
    .catch(() => undefined);
}

/** The scope changed under a read: an invalidation, not a failed request. */
export const isCacheScopeChange = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "scopeChanged" in error && error.scopeChanged === true;

const scopeChanged = () => Object.assign(new Error("Cache scope changed"), { scopeChanged: true });

async function readScoped<T>(key: string, ttlOrOpts: number | CachedOptions<T>, fn: () => Promise<T>): Promise<T> {
  const epoch = generation;
  const net = cacheNetwork();
  const version = versions.get(key) ?? 0;
  const valid = () => net === cacheNetwork() && (publicKey(key) || epoch === generation) && version === (versions.get(key) ?? 0);
  const opts: CachedOptions<T> = typeof ttlOrOpts === "number" ? { ttlMs: ttlOrOpts } : ttlOrOpts;
  const tier = opts.tier ?? "memory";
  const sk = scoped(key);
  const hit = store.get(sk);
  if (hit && Date.now() - hit.at < opts.ttlMs) return hit.value as T;
  if (tier !== "memory") {
    const row = await readRow(key);
    if (!valid()) throw scopeChanged();
    if (row && Date.now() - row.at < opts.ttlMs) {
      store.set(sk, { at: row.at, value: row.value, v: row.v });
      return row.value as T;
    }
  }
  const pending = inflight.get(sk);
  if (pending) return pending as Promise<T>;
  const p = fn()
    .then((value) => {
      if (!valid()) throw scopeChanged();
      if (!isErrorShaped(value) && (opts.shouldCache?.(value) ?? true)) {
        const entry: Entry = { at: Date.now(), value, v: CACHE_VERSION };
        store.set(sk, entry);
        writeRow(key, tier, value);
      }
      return value;
    })
    .catch(async (err: unknown) => {
      if (!valid() || !opts.staleOnError) throw err;
      const stale = hit ?? (await readRow(key));
      if (!stale || !valid()) throw err;
      return stale.value as T;
    })
    .finally(() => { if (inflight.get(sk) === p) inflight.delete(sk); });
  inflight.set(sk, p);
  return p;
}

/** Invalidated reads must be discarded; their closures may belong to an old identity. */
export const cachedRead = readScoped;

/**
 * Last cached value for THIS network, ignoring the TTL — paint the previous
 * balance instantly on reload/mode switch while the fresh read runs. Never
 * crosses networks (namespaced) and never returns another account's data
 * (logout/account switch calls clearApiCache()).
 */
export function peekCached<T>(key: string): T | null {
  const hit = store.get(scoped(key));
  return hit ? (hit.value as T) : null;
}

/**
 * Persist a value the caller already produced (a derived snapshot, not a read).
 * Same tiers and scoping as `cachedRead`, so a reload paints it before the
 * screen that computes it mounts.
 */
export function writeCached(key: string, value: unknown, tier: "local" | "device" = "device"): void {
  const sk = scoped(key);
  store.set(sk, { at: Date.now(), value, v: CACHE_VERSION });
  writeRow(key, tier, value);
}

/** Drop private reads; shared market data remains usable. */
function clearPrivate(forget: boolean): void {
  generation++;
  const prefix = cachePrefix();
  for (const k of store.keys()) if (!publicKey(k.slice(prefix.length))) store.delete(k);
  for (const k of inflight.keys()) if (!publicKey(k.slice(prefix.length))) inflight.delete(k);
  dropAllRows();
  emitReset();
  if (!forget) return;
  // Signed out: no rows survive, so the remembered PID must not either — the
  // next load has to prove who it is before it reads a balance.
  identity = "anonymous";
  try {
    window.localStorage.removeItem(identityStorageKey());
  } catch {
    /* private mode — memory scope already reset */
  }
}

/**
 * Invalidation: the data is stale, the account is not. Keeping the identity
 * matters — a clear from another tab must not turn this tab's writes into
 * `user:anonymous:*` rows, and a read that recovers by re-checking the session
 * must not clear again (that bounced clears between tabs forever).
 */
export function clearApiCache(): void {
  clearPrivate(false);
  broadcastInvalidate({ type: "all", from: SENDER });
}

/** Logout / account switch: drop the rows and the remembered PID. */
export function forgetApiCache(): void {
  clearPrivate(true);
  broadcastInvalidate({ type: "all", from: SENDER });
}

/** Drop one cached read — call after a mutation so the list refetch is real. */
export function invalidate(key: string): void {
  dropKeyLocal(key);
  broadcastInvalidate({ type: "key", key, from: SENDER });
}

/** Drop every cached read whose key starts with `prefix` (paginated feeds like
 *  `fiat.activity:<pid>:<cursor>`). */
export function invalidatePrefix(prefix: string): void {
  invalidatePrefixLocal(prefix);
  broadcastInvalidate({ type: "prefix", prefix, from: SENDER });
}
