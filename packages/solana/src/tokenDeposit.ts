// Verified SPL deposit-target resolution shared by smart-account withdrawals
// and external-wallet agent funding. Explicit and fail-closed — never guesses a
// provider's token-account convention and never creates an account.
//
// M1: only a classic SPL Token (165-byte, initialized, unfrozen) account owned
// by the classic Token program is accepted. Token-2022 accounts/extensions are
// rejected explicitly until the full source/destination/instruction path
// supports them.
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

/** Classic SPL Token Account layout (spl-token v0.4): mint(32) owner(32) amount(8) delegate(36) state(1) ... */
export const CLASSIC_TOKEN_ACCOUNT_SIZE = 165;
const CLASSIC_TOKEN_ACCOUNT_STATE_INITIALIZED = 1;

interface DecodedClassicTokenAccount {
  mint: PublicKey;
  owner: PublicKey;
}

/**
 * Decode a classic token account, throwing an explicit TokenDepositTargetError
 * for unsupported programs, wrong size, uninitialized/frozen state or mint
 * mismatch. Returns null only when the account does not exist.
 */
function decodeClassicTokenAccount(
  info: { owner: PublicKey; data: Uint8Array } | null,
  expectedMint: PublicKey,
  requiredOwner?: PublicKey,
): DecodedClassicTokenAccount | null {
  if (!info) return null;
  if (info.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new TokenDepositTargetError(
      "Token-2022 token accounts are not supported for agent funding — nothing was signed or sent.",
    );
  }
  if (!info.owner.equals(TOKEN_PROGRAM_ID)) return null;
  if (info.data.length !== CLASSIC_TOKEN_ACCOUNT_SIZE) {
    throw new TokenDepositTargetError(
      "The provider deposit address is not a valid SPL token account (unexpected size) — nothing was signed or sent.",
    );
  }
  const mint = new PublicKey(info.data.subarray(0, 32));
  const owner = new PublicKey(info.data.subarray(32, 64));
  if (!mint.equals(expectedMint)) {
    throw new TokenDepositTargetError(
      "The provider deposit address is a token account for a different mint — nothing was signed or sent.",
    );
  }
  const state = info.data[108];
  if (state === 2) {
    throw new TokenDepositTargetError(
      "The provider deposit token account is frozen — nothing was signed or sent.",
    );
  }
  if (state !== CLASSIC_TOKEN_ACCOUNT_STATE_INITIALIZED) {
    throw new TokenDepositTargetError(
      "The provider deposit token account is uninitialized — nothing was signed or sent.",
    );
  }
  if (requiredOwner && !owner.equals(requiredOwner)) return null;
  return { mint, owner };
}

/**
 * Resolve the SPL token account that receives a provider deposit for `mint`
 * from `depositAddress`:
 *  - `depositAddress` itself is a classic, initialized, unfrozen token account
 *    for `mint` → use it directly;
 *  - otherwise its existing canonical classic ATA for `mint` → use that ATA;
 *  - anything else (wrong mint, missing account, non-token, frozen,
 *    uninitialized, truncated, Token-2022) throws `TokenDepositTargetError`.
 */
export async function resolveTokenDepositTarget(
  rpc: DepositTargetRpc,
  mint: PublicKey,
  depositAddress: PublicKey,
): Promise<{ tokenAccount: PublicKey; kind: "token_account" | "wallet_ata" }> {
  const direct = await rpc.getAccountInfo(depositAddress);
  if (direct) {
    const decoded = decodeClassicTokenAccount(direct, mint);
    if (decoded) return { tokenAccount: depositAddress, kind: "token_account" };
  }
  const ata = await getAssociatedTokenAddress(mint, depositAddress, true, TOKEN_PROGRAM_ID);
  const ataInfo = await rpc.getAccountInfo(ata);
  const decodedAta = decodeClassicTokenAccount(ataInfo, mint, depositAddress);
  if (decodedAta) return { tokenAccount: ata, kind: "wallet_ata" };
  throw new TokenDepositTargetError(
    "The provider deposit address has no verified token account for this mint — nothing was signed or sent.",
  );
}
