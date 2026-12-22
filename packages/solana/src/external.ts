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

export interface TransactionSimulationResult {
  ok: boolean;
  error?: string;
}

/** Hard ceiling for a read-only transaction simulation request. */
export const SOLANA_SIMULATION_TIMEOUT_MS = 5000;

function simulationErrorFromTxError(err: unknown): string {
  let text: string;
  try {
    text = typeof err === "string" ? err : JSON.stringify(err);
  } catch {
    text = String(err);
  }
  if (/insufficientfunds|insufficient funds/i.test(text)) {
    return "This wallet doesn't have enough SOL for the transfer and network fee. Nothing was signed or sent.";
  }
  if (/blockhashnotfound/i.test(text)) {
    return "The prepared transfer expired before it could be simulated — try again. Nothing was signed or sent.";
  }
  if (/accountnotfound|invalidaccountforfee/i.test(text)) {
    return "The wallet account wasn't found on this network — nothing was signed or sent.";
  }
  return "The transfer would fail on-chain — nothing was signed or sent.";
}

/**
 * Read-only `simulateTransaction` for a prepared (unsigned) transaction before
 * an external wallet asks the user to sign. Bounded per-endpoint timeout; any
 * transport/RPC/revert failure returns `{ ok: false, error }`, never success.
 */
export async function simulateTransaction(
  transaction: Transaction | VersionedTransaction | object,
  rpcUrl: string | string[],
  timeoutMs: number = SOLANA_SIMULATION_TIMEOUT_MS,
): Promise<TransactionSimulationResult> {
  let encoded: string;
  try {
    const candidate = transaction as { serialize?: unknown };
    if (!candidate || typeof candidate !== "object" || typeof candidate.serialize !== "function") {
      throw new Error("no transaction");
    }
    const raw =
      transaction instanceof VersionedTransaction
        ? transaction.serialize()
        : (transaction as Transaction).serialize({ requireAllSignatures: false, verifySignatures: false });
    encoded = Buffer.from(raw).toString("base64");
  } catch {
    return { ok: false, error: "The prepared transaction couldn't be serialized for simulation. Nothing was signed or sent." };
  }
  const urls = (Array.isArray(rpcUrl) ? rpcUrl : [rpcUrl]).filter(
    (url) => typeof url === "string" && url.length > 0,
  );
  if (urls.length === 0) {
    return { ok: false, error: "No Solana RPC is configured — the transfer couldn't be simulated. Nothing was signed or sent." };
  }
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "simulateTransaction",
    params: [encoded, { encoding: "base64", commitment: "confirmed", sigVerify: false }],
  });
  let lastError = "Couldn't reach the Solana RPC to simulate the transfer. Nothing was signed or sent.";
  for (const url of urls) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      lastError = timedOut
        ? "The Solana RPC didn't respond in time — the transfer wasn't simulated. Nothing was signed or sent."
        : "Couldn't reach the Solana RPC to simulate the transfer. Nothing was signed or sent.";
      continue;
    }
    if (!res.ok) {
      lastError = `The Solana RPC returned an error (HTTP ${res.status}) — the transfer wasn't simulated. Nothing was signed or sent.`;
      continue;
    }
    let json: { result?: { value?: unknown }; error?: unknown };
    try {
      json = (await res.json()) as { result?: { value?: unknown }; error?: unknown };
    } catch {
      lastError = "The Solana RPC returned an invalid simulation response. Nothing was signed or sent.";
      continue;
    }
    if (json.error !== undefined && json.error !== null) {
      lastError = "The Solana RPC couldn't simulate the transfer. Nothing was signed or sent.";
      continue;
    }
    const value: unknown = json.result?.value;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      lastError = "The Solana RPC returned an invalid simulation response. Nothing was signed or sent.";
      continue;
    }
    const err = (value as { err?: unknown }).err;
    if (err === undefined) {
      lastError = "The Solana RPC returned an invalid simulation response. Nothing was signed or sent.";
      continue;
    }
    if (err !== null) {
      return { ok: false, error: simulationErrorFromTxError(err) };
    }
    return { ok: true };
  }
  return { ok: false, error: lastError };
}
