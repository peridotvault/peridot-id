// Network-mode store (ANT-15 req 3+4 UI). Server-driven testnet: the API
// registry is the source of truth for chain/RPC/program per selection; the
// wallet only persists the user's selection and re-fetches selection-scoped
// data on switch. Balances are never merged client-side.
//
// Since the two networks are two API deployments (identity on mainnet, data
// per network), the mode picks the API origin (config.ts) once per page load
// and switching RELOADS the page at the current URL — the page stays put while
// no client, cache, or in-flight request can straddle two networks.
//
// Safety: default OFF (mainnet). Only VITE_NETWORK_MODE=testnet opts in.

import { BOOT_NETWORK_MODE, NETWORK_MODE_KEY, apiBaseUrl, type NetworkMode } from "../app/config.ts";

export type { NetworkMode };

/** Failsafe: never leave signing blocked if a reload never settles.
 * 30s — QA (ANT-34 re-run) observed HomeData.load() ~30s on devnet RPC;
 * a 5s cap re-enabled signing while balances were still stale. */
const TRANSITION_FAILSAFE_MS = 30000;

type Listener = () => void;
const listeners = new Set<Listener>();

function emit(): void {
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      /* a dead subscriber must not break the store */
    }
  });
}

let mem: NetworkMode = BOOT_NETWORK_MODE;
let switching = false;
let failsafe: ReturnType<typeof setTimeout> | null = null;

export function getNetworkMode(): NetworkMode {
  return mem;
}

/** True when the user selected Testnet Mode. */
export function isTestnetMode(): boolean {
  return mem === "testnet";
}

/** True while a network switch is propagating (signing stays blocked). */
export function isNetworkSwitching(): boolean {
  return switching;
}

export function subscribeNetworkMode(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function clearFailsafe(): void {
  if (failsafe !== null) {
    clearTimeout(failsafe);
    failsafe = null;
  }
}

/**
 * Open the transition window without changing the mode (chain-selection
 * switches reuse the same signing-block + failsafe: data hooks reload on the
 * notification and close the window via endNetworkTransition()).
 */
export function beginNetworkTransition(): void {
  switching = true;
  emit();
  clearFailsafe();
  failsafe = setTimeout(endNetworkTransition, TRANSITION_FAILSAFE_MS);
}

/**
 * Persist a mode change and reload AT THE CURRENT URL (the page route, tab
 * overlay params and scroll page stay the same; only the data switches
 * network). The API origin, cache namespace and client are rebuilt from the
 * stored mode on boot, so nothing can straddle two networks.
 */
export function setNetworkMode(mode: NetworkMode): void {
  if (mode === mem) return;
  mem = mode;
  // Deliberately localStorage, not the Dexie prefs: the boot/read paths read
  // this key synchronously to pick network-scoped storage.
  try {
    window.localStorage.setItem(NETWORK_MODE_KEY, mode);
    // A manual switch overrides any dapp popup's tab-scoped network override.
    window.sessionStorage.removeItem("pid_popup_network_mode");
    // Drop a `?env=` override still in the address bar so the reload boots
    // the chosen mode instead of resurrecting the old one.
    const url = new URL(window.location.href);
    if (url.searchParams.has("env")) {
      url.searchParams.delete("env");
      window.history.replaceState(window.history.state, "", url.toString());
    }
  } catch {
    /* non-fatal */
  }
  window.location.reload();
}

/** Idempotent: closes the transition window (notifies only on change). */
export function endNetworkTransition(): void {
  clearFailsafe();
  if (!switching) return;
  switching = false;
  emit();
}

/** Display label for the current selection. */
export function networkLabel(mode: NetworkMode = mem): string {
  return mode === "testnet" ? "Testnet" : "Mainnet";
}

/**
 * Solana mainnet presence signal (ANT-78, consumes Tyler ANT-75
 * `GET /v1/chains/solana-availability`). Data-driven re-enable of the
 * ANT-74 hide: mainnet mode shows Solana UI only when the registry reports
 * `available === true` (an active non-testnet Solana row carries a program
 * contract). Testnet mode always shows Solana UI (no fetch needed).
 *
 * Fail-closed: any fetch failure, non-200, or malformed body keeps the
 * cached value (default false) and clears the in-flight slot so the next
 * screen load retries. The 30s client TTL mirrors the server
 * `CACHE_TTL_MS` so we never fetch more often than the server recomputes;
 * concurrent callers share one in-flight request (no per-render storms —
 * call refresh from effects, never during render).
 */
export interface SolanaMainnetAvailability {
  available: boolean;
  reference: string | null;
  program: string | null;
  rpcUrl: string | null;
}

const SOLANA_AVAILABILITY_TTL_MS = 30_000;

let solanaMainnetAvailable = false;
let solanaAvailableAt = 0;
let solanaInFlight: Promise<boolean> | null = null;

/** Drop the mainnet-availability cache (mode switch / tests). */
function resetSolanaAvailability(): void {
  solanaMainnetAvailable = false;
  solanaAvailableAt = 0;
  solanaInFlight = null;
}

/** Raw cached mainnet flag (default false = fail closed). Testnet callers
 * should use isSolanaAvailable() which short-circuits to true. */
export function getSolanaMainnetAvailable(): boolean {
  return solanaMainnetAvailable;
}

/** Test helper: drop the cache + in-flight slot. */
export function resetSolanaAvailabilityForTests(): void {
  resetSolanaAvailability();
}

/**
 * Refresh the cached mainnet flag. Testnet mode short-circuits to true
 * with no network call. Mainnet mode returns the cache when fresh (<30s),
 * otherwise shares one in-flight GET and updates the cache on success.
 */
export function refreshSolanaAvailability(): Promise<boolean> {
  if (isTestnetMode()) return Promise.resolve(true);
  const now = Date.now();
  if (solanaAvailableAt !== 0 && now - solanaAvailableAt < SOLANA_AVAILABILITY_TTL_MS) {
    return Promise.resolve(solanaMainnetAvailable);
  }
  if (solanaInFlight) return solanaInFlight;
  const run = (async (): Promise<boolean> => {
    try {
      const res = await fetch(`${apiBaseUrl()}/v1/chains/solana-availability`, {
        headers: { accept: "application/json" },
      });
      if (!res.ok) return solanaMainnetAvailable;
      const body = (await res.json()) as Partial<SolanaMainnetAvailability>;
      const next = body.available === true;
      if (next !== solanaMainnetAvailable) {
        solanaMainnetAvailable = next;
        emit();
      }
      solanaAvailableAt = Date.now();
      return solanaMainnetAvailable;
    } catch {
      // Fail closed — keep the cached value so the next screen load retries.
      return solanaMainnetAvailable;
    } finally {
      solanaInFlight = null;
    }
  })();
  solanaInFlight = run;
  return run;
}

/**
 * ANT-73 / ANT-74 hide, now data-driven (ANT-78 AC3): Testnet Mode always
 * shows Solana UI; mainnet mode shows it only when the registry signal
 * reports available === true. EVM rows are unaffected either way.
 */
export function isSolanaAvailable(): boolean {
  if (isTestnetMode()) return true;
  return solanaMainnetAvailable;
}

/**
 * Explorer `?cluster=` suffix for the selection. An explicit tx network wins
 * (registry rows carry isTestnet); otherwise the current selection applies.
 */
export function explorerClusterParam(txNetwork?: string | null): string {
  const n = (txNetwork ?? "").toLowerCase();
  if (n === "devnet" || n === "testnet") return "?cluster=devnet";
  if (!txNetwork && isTestnetMode()) return "?cluster=devnet";
  return "";
}

/** Full Solana explorer URL for a signature under the current selection. */
export function solanaExplorerTxUrl(txHash: string | null, txNetwork?: string | null): string {
  return `https://explorer.solana.com/tx/${txHash ?? ""}${explorerClusterParam(txNetwork)}`;
}
