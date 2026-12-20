// Plain SOL/SPL transfers for an EXTERNAL (injected) wallet. Phantom signs and
// broadcasts; this module only builds the transaction, because web3.js may live
// behind this package (web3.js layering rule) and the wallet app may not.
import { AddressLookupTableAccount, ComputeBudgetProgram, Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { b64urlToBytes } from "@peridotvault/pid-core";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { resolveTokenDepositTarget } from "./tokenDeposit.js";

/** Opaque handle: callers forward `transaction` to the provider untouched. */
export interface PreparedExternalTransfer {
  transaction: object;
}

/** One program call from a server-built swap quote (base64url instruction data). */
export interface ExternalSwapCall {
  target: string;
  metas: { address: string; writable: boolean; signer: boolean }[];
  data: string;
}

/**
 * One plain transfer from `from` (an external wallet's address) to `to`.
 * `mint` omitted = native SOL. `amount` is base units (lamports / token units).
 * No fee payment is added here — the wallet adds its own when it signs.
 */
async function workingConnection(endpoint: string | string[]): Promise<Connection> {
  const urls = Array.isArray(endpoint) ? endpoint : [endpoint];
  let lastError: unknown = null;
  for (const url of urls) {
    try {
      const connection = new Connection(url, "confirmed");
      await connection.getLatestBlockhash();
      return connection;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError ?? new Error("Solana RPC is unavailable");
}

export interface ExternalTransferConnection {
  getLatestBlockhash(): Promise<{ blockhash: string }>;
  getAccountInfo(pubkey: PublicKey): Promise<{ owner: PublicKey; data: Uint8Array } | null>;
}

export interface ExternalTransferInput {
  rpcUrl: string | string[];
  from: string;
  to: string;
  amount: bigint;
  mint?: string;
  /**
   * Agent-payment provider deposit address. When set, SPL funding uses the
   * verified deposit-target resolver (fail-closed) and sends directly to the
   * resolved token account with NO account-creation instruction.
   */
  depositAddress?: string;
}

export async function buildExternalTransfer(input: ExternalTransferInput): Promise<PreparedExternalTransfer> {
  const connection = await workingConnection(input.rpcUrl);
  return buildExternalTransferWithConnection(connection, input);
}

/** Same as `buildExternalTransfer` with an injectable connection (tests). */
export async function buildExternalTransferWithConnection(
  connection: ExternalTransferConnection,
  input: Omit<ExternalTransferInput, "rpcUrl">,
): Promise<PreparedExternalTransfer> {
  const { blockhash } = await connection.getLatestBlockhash();
  const from = new PublicKey(input.from);
  const to = new PublicKey(input.to);
  if (input.depositAddress && !input.mint && input.depositAddress !== input.to) {
    throw new Error("Destination does not match the provider deposit address — nothing was signed");
  }
  const transaction = new Transaction({ feePayer: from, recentBlockhash: blockhash });
  if (!input.mint) {
    transaction.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: input.amount }));
  } else {
    const mint = new PublicKey(input.mint);
    // Classic Token program consistently for source ATA derivation, destination
    // resolution and the transfer instruction (M1; Token-2022 targets are refused).
    const source = await getAssociatedTokenAddress(mint, from, false, TOKEN_PROGRAM_ID);
    if (input.depositAddress) {
      // Verified deposit target: classic, initialized, unfrozen token account
      // or existing canonical ATA only; never derive from the owner or create.
      const resolved = await resolveTokenDepositTarget(connection, mint, new PublicKey(input.depositAddress));
      transaction.add(
        createTransferInstruction(source, resolved.tokenAccount, from, input.amount, [], TOKEN_PROGRAM_ID),
      );
    } else {
      const destination = await getAssociatedTokenAddress(mint, to, false, TOKEN_PROGRAM_ID);
      // Idempotent: an existing destination account is left alone.
      transaction.add(
        createAssociatedTokenAccountIdempotentInstruction(from, destination, to, mint, TOKEN_PROGRAM_ID),
      );
      transaction.add(createTransferInstruction(source, destination, from, input.amount, [], TOKEN_PROGRAM_ID));
    }
  }
  return { transaction };
}

/**
 * Assemble a server-quoted Solana swap (Jupiter build calls) into one
 * transaction signed by an external wallet (`feePayer`). No fee payment is
 * added here — the wallet adds its own when it signs.
 */
export async function buildExternalSwap(input: {
  rpcUrl: string | string[];
  feePayer: string;
  calls: ExternalSwapCall[];
  lookupTables?: string[];
}): Promise<PreparedExternalTransfer> {
  const connection = await workingConnection(input.rpcUrl);
  const { blockhash } = await connection.getLatestBlockhash();
  const feePayer = new PublicKey(input.feePayer);
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ...input.calls.map(
      (call) =>
        new TransactionInstruction({
          programId: new PublicKey(call.target),
          keys: call.metas.map((m) => ({
            pubkey: new PublicKey(m.address),
            isSigner: m.signer,
            isWritable: m.writable,
          })),
          data: Buffer.from(b64urlToBytes(call.data)) as Buffer,
        }),
    ),
  ];
  // Jupiter routes usually exceed the 1232-byte legacy packet without the
  // route's lookup tables; compile a v0 message when the tables are available.
  if (input.lookupTables?.length) {
    const tables = (
      await Promise.all(
        input.lookupTables.map((address) =>
          connection
            .getAddressLookupTable(new PublicKey(address))
            .then((res) => res.value)
            .catch(() => null),
        ),
      )
    ).filter((t): t is AddressLookupTableAccount => t !== null);
    if (tables.length > 0) {
      const message = new TransactionMessage({ payerKey: feePayer, recentBlockhash: blockhash, instructions }).compileToV0Message(tables);
      return { transaction: new VersionedTransaction(message) };
    }
  }
  const transaction = new Transaction({ feePayer, recentBlockhash: blockhash });
  for (const ix of instructions) transaction.add(ix);
  return { transaction };
}
