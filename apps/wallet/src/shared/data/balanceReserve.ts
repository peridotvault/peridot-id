// "Max" helpers shared by every spend flow: a native-SOL balance must keep
// enough back for the network + relayer fee (and, for swaps, account rent).
// Token balances are never reduced for fees — gas is paid in SOL separately.

/** Network fee (5000 lamports/signature) + 50% protocol fee + drift headroom. */
export const SOL_SEND_FEE_RESERVE_LAMPORTS = 10_000n;
/** Rent-exempt associated token account (~0.00204 SOL). */
export const ATA_RENT_LAMPORTS = 2_039_280n;
/** Swap may create a destination ATA and a temporary wrapped-SOL account. */
export const SOL_SWAP_FEE_RESERVE_LAMPORTS = SOL_SEND_FEE_RESERVE_LAMPORTS + ATA_RENT_LAMPORTS * 2n;

export interface SpendOptions {
  /** True when the spent asset is native SOL (lamports). */
  isSol: boolean;
  /** Override the fee reserve; defaults to the send reserve. */
  reserveLamports?: bigint;
}

/** Base units a user can actually spend from `raw` without starving the fee. */
export function spendableBaseUnits(raw: string, options: SpendOptions): bigint {
  let balance: bigint;
  try {
    balance = BigInt(raw);
  } catch {
    return 0n;
  }
  if (balance <= 0n) return 0n;
  if (!options.isSol) return balance;
  const reserve = options.reserveLamports ?? SOL_SEND_FEE_RESERVE_LAMPORTS;
  return balance > reserve ? balance - reserve : 0n;
}

/** Percent of the spendable balance (100% uses the fee-reserved maximum). */
export function percentBaseUnits(raw: string, percent: number, options: SpendOptions): bigint {
  const spendable = spendableBaseUnits(raw, options);
  if (percent >= 100) return spendable;
  const p = BigInt(Math.max(0, Math.min(100, Math.floor(percent))));
  return (spendable * p) / 100n;
}

/** Exact plain-decimal amount (no grouping) for filling an amount field. */
export function baseUnitsToHuman(raw: string, decimals: number): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, padded.length - decimals) || "0";
  const frac = padded.slice(padded.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
