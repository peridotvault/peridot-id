import type { ChainAccount } from "@peridotvault/pid-types";
import type { PeridotClient } from "@peridotvault/pid-sdk-js";
import { cachedRead } from "../data/apiCache";
import { isTestnetMode, refreshSolanaAvailability } from "../data/networkMode";

/**
 * Read-only provisioning check (no side effects, no DOKU calls). True when the
 * on-chain wallet record is missing. Anything unexpected → false (fail open to
 * home; login never traps). There is no fiat onboarding: the balance lives on
 * the internal ledger and is created lazily on the first paid deposit.
 *
 * Shares its `wallet.me` result with Home's first load (5s) — same row, same
 * second, so one request instead of two.
 */
export async function needsProvisioning(peridot: PeridotClient): Promise<boolean> {
  // No smart-account program on this network yet (mainnet until deployed):
  // never trap wallet-only logins in a setup that cannot complete. Home reads
  // the linked wallet directly and shows the mainnet-idle state for the rest.
  const canProvision = isTestnetMode() || (await refreshSolanaAvailability());
  if (!canProvision) return false;
  try {
    const acc = await cachedRead("wallet.me", { ttlMs: 10_000, tier: "device", staleOnError: true }, () => peridot.wallet.me());
    if (typeof acc === "object" && acc !== null && "statusCode" in acc) return true;
    if (!Array.isArray(acc)) return false;
    return !(acc as ChainAccount[]).some(
      (row) => row.accountType === "smart_account" && row.chainNamespace === "solana",
    );
  } catch {
    return false;
  }
}
