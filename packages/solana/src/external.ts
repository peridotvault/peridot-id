// Plain SOL/SPL transfers for an EXTERNAL (injected) wallet. Phantom signs and
// broadcasts; this module only builds the transaction, because web3.js may live
// behind this package (web3.js layering rule) and the wallet app may not.
import { Connection, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddress,
} from "@solana/spl-token";

/** Opaque handle: callers forward `transaction` to the provider untouched. */
export interface PreparedExternalTransfer {
  transaction: object;
}

/**
 * One plain transfer from `from` (an external wallet's address) to `to`.
 * `mint` omitted = native SOL. `amount` is base units (lamports / token units).
 * No fee payment is added here — the wallet adds its own when it signs.
 */
export async function buildExternalTransfer(input: {
  rpcUrl: string;
  from: string;
  to: string;
  amount: bigint;
  mint?: string;
}): Promise<PreparedExternalTransfer> {
  const { blockhash } = await new Connection(input.rpcUrl, "confirmed").getLatestBlockhash();
  const from = new PublicKey(input.from);
  const to = new PublicKey(input.to);
  const transaction = new Transaction({ feePayer: from, recentBlockhash: blockhash });
  if (!input.mint) {
    transaction.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: input.amount }));
  } else {
    const mint = new PublicKey(input.mint);
    const source = await getAssociatedTokenAddress(mint, from);
    const destination = await getAssociatedTokenAddress(mint, to);
    // Idempotent: an existing destination account is left alone.
    transaction.add(createAssociatedTokenAccountIdempotentInstruction(from, destination, to, mint));
    transaction.add(createTransferInstruction(source, destination, from, input.amount));
  }
  return { transaction };
}
