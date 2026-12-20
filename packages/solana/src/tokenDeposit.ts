// Verified SPL deposit-target resolution shared by smart-account withdrawals
// and external-wallet agent funding. Explicit and fail-closed — never guesses a
// provider's token-account convention and never creates an account.
import { getAssociatedTokenAddress, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

/** A provider deposit address has no verified SPL token account for the mint. */
export class TokenDepositTargetError extends Error {
  readonly code = "deposit_target_unresolved";
  constructor(message: string) {
    super(message);
    this.name = "TokenDepositTargetError";
  }
}

export interface DepositTargetRpc {
  getAccountInfo(pubkey: PublicKey): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
}

/**
 * Resolve the SPL token account that receives a provider deposit for `mint`
 * from `depositAddress`:
 *  - `depositAddress` itself is an initialized token account for `mint` → use it;
 *  - otherwise its canonical ATA exists on-chain for `mint` → use that ATA;
 *  - anything else (wrong mint, missing account, non-token) throws
 *    `TokenDepositTargetError`.
 */
export async function resolveTokenDepositTarget(
  rpc: DepositTargetRpc,
  mint: PublicKey,
  depositAddress: PublicKey,
): Promise<{ tokenAccount: PublicKey; kind: "token_account" | "wallet_ata" }> {
  const tokenProgramIds = new Set([TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]);
  const isTokenAccountForMint = (info: { owner: PublicKey; data: Uint8Array } | null): boolean => {
    if (!info || !tokenProgramIds.has(info.owner.toBase58())) return false;
    if (info.data.length < 72) return false;
    return new PublicKey(info.data.subarray(0, 32)).equals(mint);
  };
  const direct = await rpc.getAccountInfo(depositAddress);
  if (isTokenAccountForMint(direct)) {
    return { tokenAccount: depositAddress, kind: "token_account" };
  }
  if (direct && tokenProgramIds.has(direct.owner.toBase58())) {
    throw new TokenDepositTargetError(
      "The provider deposit address is a token account for a different mint — nothing was signed or sent.",
    );
  }
  const ata = await getAssociatedTokenAddress(mint, depositAddress, true);
  const ataInfo = await rpc.getAccountInfo(ata);
  if (isTokenAccountForMint(ataInfo)) {
    const owner = new PublicKey(ataInfo!.data.subarray(32, 64));
    if (owner.equals(depositAddress)) return { tokenAccount: ata, kind: "wallet_ata" };
  }
  throw new TokenDepositTargetError(
    "The provider deposit address has no verified token account for this mint — nothing was signed or sent.",
  );
}
