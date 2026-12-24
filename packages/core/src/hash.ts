// Shared Solana constants and pure helpers for the Peridot smart-account program.
//
// The instruction/account layouts here MUST match `contracts/svm/smart-account/src`
// exactly — a mismatch fails on-chain. Task 005's integration suite is the cross-check.
// Browser-safe: no Buffer, no node:crypto (WebCrypto for SHA-256).

import { PublicKey } from "@solana/web3.js";
import { concat, fromAscii, pidToSeed32, sha256 as hashSha256, sha256Sync, u16le, u64le, i64le } from "./bytes.js";
import type { Bytes } from "./bytes.js";

export { pidToSeed32 };

export const PID_PROGRAM_ID = new PublicKey("CiwLJ1hMNjSRdZj2yMVt9BseRTjVd4pjz7Mxr9yXf6NT");
export const SECP256R1_PRECOMPILE = new PublicKey("Secp256r1SigVerify1111111111111111111111111");
export const INSTRUCTIONS_SYSVAR = new PublicKey("Sysvar1nstructions1111111111111111111111111");

/** Domain separator for the signed authorization payload (PRD_v4 §25). */
export const DOMAIN = fromAscii("PID|SOLANA|SMART_ACCOUNT|v1");
/** V2 domain (frozen). V1 payloads can never verify as V2. */
export const DOMAIN_V2 = fromAscii("PID|SOLANA|SMART_ACCOUNT|v2");
/** V3 domain (canonical). V2 payloads can never verify as V3. */
export const DOMAIN_V3 = fromAscii("PID|SOLANA|SMART_ACCOUNT|v3");
/** V4 domain (ANT-544 B5, ANT-556): V3 semantics plus the user-approved `max_total_fee` bound. */
export const DOMAIN_V4 = fromAscii("PID|SOLANA|SMART_ACCOUNT|v4");
/** V5 domain (ANT-868 B4): V3 semantics plus the program/cluster binding
 * (`program_id ‖ CLUSTER_ID` after the op-tag). V3/V4 payloads can never
 * verify as V5. */
export const DOMAIN_V5 = fromAscii("PID|SOLANA|SMART_ACCOUNT|v5");

/** V2 operation tags — first payload byte after the domain (match program discriminators). */
export const OP = {
  initialize: 0,
  withdrawSol: 1,
  withdrawToken: 2,
  updateAuthority: 3,
  close: 4,
  activate: 5,
  execute: 6,
} as const;

/** Instruction discriminators (must match `src/instructions/mod.rs`). */
export const IX = {
  initialize: 0,
  withdrawSol: 1,
  withdrawToken: 2,
  updateAuthority: 3,
  close: 4,
  activate: 5,
  execute: 6,
} as const;

/** V4 fee-capped discriminators (must match `src/instructions/mod.rs` 11-14). */
export const IX_V4 = {
  withdrawSol: 11,
  withdrawToken: 12,
  execute: 13,
  activate: 14,
} as const;

/**
 * V5 cluster-bound discriminators (ANT-868 B4 proving slice — must match
 * `src/instructions/mod.rs` 20-21). Each mirrors its V3 counterpart's layout
 * byte-for-byte; the signed payload additionally binds `program_id ‖
 * CLUSTER_ID` after the op-tag. 22-29 (owner) and 30-32 (session) are
 * RESERVED for the remaining-path migration.
 */
export const IX_V5 = {
  updateAuthority: 20,
  execute: 21,
} as const;

/** V5 operation tags — equal the V5 discriminators (domain/op-tag rule). */
export const OP_V5 = {
  updateAuthority: 20,
  execute: 21,
} as const;

/** ANT-866 B1 close-grace discriminators (must match `src/instructions/mod.rs`
 * 33-35). Teardown is a two-phase owner-authorized flow with an unclaim grace
 * window plus a permanent tombstone; immediate `Close` (4) is deprecated.
 */
export const IX_CLOSE = {
  request: 33,
  cancel: 34,
  finalize: 35,
} as const;

/** ANT-866 B1 close-grace op-tags (request/cancel are V3-domain owner-signed). */
export const OP_CLOSE = {
  request: 33,
  cancel: 34,
} as const;

/** Unclaim grace window in seconds (must match `state::CLOSE_GRACE_SECS`). */
export const CLOSE_GRACE_SECS = 604_800;

/** Guardian time-lock recovery discriminators (must match
 * `src/instructions/mod.rs` 38-41). 37 stays unassigned. */
export const IX_RECOVERY = {
  setGuardian: 38,
  initiateRecovery: 39,
  cancelRecovery: 40,
  finalizeRecovery: 41,
} as const;

/** Guardian recovery V3 op-tags — equal the owner-signed discriminators.
 * Initiate (guardian-signed) and finalize (permissionless) carry no passkey
 * payload, so they have no op-tag. */
export const OP_RECOVERY = {
  setGuardian: 38,
  cancelRecovery: 40,
} as const;

/** Seconds between recovery initiation and permissionless finalize (3 days,
 * matches `state::RECOVERY_DELAY_SECS`). */
export const RECOVERY_DELAY_SECS = 259_200;
/** Guardian-config PDA data length (version 1 | guardian [32] | revision u8). */
export const GUARDIAN_CONFIG_LEN = 34;
/** Recovery-ticket PDA data length (version 1 | new [33] | old [33] | deadline i64 | guardian_revision u8). */
export const RECOVERY_TICKET_LEN = 76;

/**
 * ANT-635 revenue-vault discriminators (must match `src/instructions/mod.rs`
 * 15-18). Spec ANT-637 reserved 11-14, but those were already taken by the V4
 * siblings, so the vault family starts at 15 (additive-only preserved).
 */
export const IX_VAULT = {
  initTreasury: 15,
  withdrawRevenue: 16,
  addAdmin: 17,
  removeAdmin: 18,
} as const;

/** Revenue-vault PDA seeds (must match `src/treasury.rs`). */
export const TREASURY_SEED = "treasury";
export const CONFIG_SEED = "config";
/** Revenue-config PDA space: 8-byte header + 8 x 32-byte admin slots. */
export const REVENUE_CONFIG_LEN = 264;
/** Maximum live vault admins (floor 1 enforced on-chain). */
export const MAX_VAULT_ADMINS = 8;

/** V4 operation tags — equal to the V4 discriminators (auth.rs convention). */
export const OP_V4 = {
  withdrawSol: 11,
  withdrawToken: 12,
  execute: 13,
  activate: 14,
  executeBatch: 36,
} as const;

/** V4 batch execute discriminator (matches execute_batch.rs). */
export const IX_BATCH = { execute: 36 } as const;

/** Fee-policy v2 (ANT-747 pure 50%): accepted for pre-change signed intents;
 * percentage leg 5000 bps, floor leg REMOVED — v2 settles the pure percentage
 * leg, identically to v1, on every chain. */
export const FEE_POLICY_V2 = 2;
export const PROTOCOL_FEE_BPS_V2 = 5000;
/** Fee-policy v3: EVM 10% (1000 bps); SVM flat 10_000 lamports per sponsored action. */
export const FEE_POLICY_V3 = 3;
export const PROTOCOL_FEE_BPS_V3 = 1000;
export const SVM_PROTOCOL_FEE_LAMPORTS_V3 = 10_000n;
/**
 * Historical v2 chain floor (ANT-544 B2: 0.000017 SOL = 17_000 lamports).
 * ANT-747 removed the floor leg on-chain — pinned at 0. Kept exported so
 * existing imports keep compiling; new code must treat v2 as pure percent.
 */
export const CHAIN_MIN_LAMPORTS_V2 = 0n;

/** Execute meta flags (bit 0 = writable, bit 1 = signer) — match `execute.rs`. */
export const EXECUTE_FLAG = { writable: 1, signer: 2 } as const;

/** Protocol-level execute caps — match `execute.rs` (tx size binds first in practice). */
export const MAX_EXECUTE_METAS = 64;
export const MAX_EXECUTE_DATA = 10_240;

/** One bound account of a generic execute call. */
export interface ExecuteMeta {
  address: PublicKey;
  writable: boolean;
  signer: boolean;
}

export function sha256(data: Uint8Array): Promise<Uint8Array> {
  return hashSha256(data);
}

export async function base64url(data: Uint8Array): Promise<string> {
  const { b64url } = await import("./bytes.js");
  return b64url(data);
}

/** Derive the smart-account PDA: seeds ["peridot_id", "account", sha256(pid)].
 *
 * B1 (ANT-866): PID-KEY BOUND — seeds are
 * `["peridot_id", "account", account_id, sha256(authority)]`, so the PDA
 * commits to the claiming passkey and pre-funded PDAs are unclaimable by any
 * other key. `authority` is the 33-byte compressed secp256r1 key.
 * @deprecated Keyless derivation yields addresses that no longer exist
 * on-chain. Use the `authority` form — retained for indexers only.
 */
export function deriveSmartAccountAddress(pid: string, programId?: PublicKey): {
  address: PublicKey;
  bump: number;
};
export function deriveSmartAccountAddress(
  pid: string,
  authority: Uint8Array,
  programId?: PublicKey,
): {
  address: PublicKey;
  bump: number;
};
export function deriveSmartAccountAddress(
  pid: string,
  authorityOrProgram?: Uint8Array | PublicKey,
  programId: PublicKey = PID_PROGRAM_ID,
): {
  address: PublicKey;
  bump: number;
} {
  let authority: Uint8Array | undefined;
  if (authorityOrProgram instanceof PublicKey) {
    programId = authorityOrProgram;
  } else {
    authority = authorityOrProgram;
  }
  const seeds: Uint8Array[] = [Buffer.from("peridot_id"), Buffer.from("account"), pidToSeed32(pid) as unknown as Buffer];
  if (authority) {
    if (authority.length !== 33) throw new Error("vault authority must be 33 bytes");
    seeds.push(vaultKeyHash(authority) as unknown as Buffer);
  }
  const [address, bump] = PublicKey.findProgramAddressSync(seeds, programId);
  return { address, bump };
}

/** PID-key binding hash: `sha256(33-byte compressed authority)` (matches `state::vault_key_hash`). */
export function vaultKeyHash(authority: Uint8Array): Uint8Array {
  if (authority.length !== 33) throw new Error("vault authority must be 33 bytes");
  return sha256Sync(authority);
}

/**
 * Domain-separated authorization payload hash — the value the SDK puts in the WebAuthn
 * challenge. Must match `auth::payload_hash` in the program.
 */
export async function buildAuthorizationPayload(parts: Uint8Array[]): Promise<Uint8Array> {
  return hashSha256(concat(DOMAIN, ...parts));
}

/** Convenience for the common WITHDRAW_SOL payload (fee recipient bound — cannot be swapped). */
export async function buildWithdrawPayload(
  nonce: bigint,
  amount: bigint,
  destination: PublicKey,
  expiry: number,
  relayFeeLamports: bigint = 0n,
  treasury: PublicKey,
): Promise<Uint8Array> {
  return buildAuthorizationPayload([u64le(nonce), u64le(amount), destination.toBytes(), i64le(expiry), u64le(relayFeeLamports), treasury.toBytes()]);
}

/** WITHDRAW_TOKEN payload: also binds the treasury and the debited source ATA. */
export async function buildWithdrawTokenPayload(
  nonce: bigint,
  amount: bigint,
  destinationAta: PublicKey,
  expiry: number,
  relayFeeLamports: bigint,
  treasury: PublicKey,
  sourceAta: PublicKey,
): Promise<Uint8Array> {
  return buildAuthorizationPayload([u64le(nonce), u64le(amount), destinationAta.toBytes(), i64le(expiry), u64le(relayFeeLamports), treasury.toBytes(), sourceAta.toBytes()]);
}

/** INITIALIZE payload: only the new authority itself can claim the PDA (no squat). */
export async function buildInitializePayload(
  accountId32: Uint8Array,
  authorityCompressed: Uint8Array,
): Promise<Uint8Array> {
  return buildAuthorizationPayload([accountId32, authorityCompressed]);
}

/** ACTIVATE payload: binds the claim, the fee, its expiry, and the fee recipient. */
export async function buildActivatePayload(
  accountId32: Uint8Array,
  authorityCompressed: Uint8Array,
  activationFeeLamports: bigint,
  expiry: number,
  treasury: PublicKey,
): Promise<Uint8Array> {
  return buildAuthorizationPayload([accountId32, authorityCompressed, u64le(activationFeeLamports), i64le(expiry), treasury.toBytes()]);
}

/**
 * The exact bytes a WebAuthn passkey signs: `authenticatorData ‖ sha256(clientDataJSON)`.
 * This becomes the secp256r1 precompile's `message_data`.
 */
export async function buildWebAuthnMessage(authenticatorData: Uint8Array, clientDataJSON: Uint8Array): Promise<Uint8Array> {
  return concat(authenticatorData, await hashSha256(clientDataJSON));
}

// ---------------------------------------------------------------------------
// V2 builders (frozen legacy — see contracts/WHITEPAPER.md §2).
// Every payload starts with the one-byte op-tag followed by the 32-byte
// account_id, so cross-account and cross-operation replay is impossible.
// `maxFee` is the user-signed absolute cap; `fee` itself travels unattested in
// instruction data and is enforced on-chain as `fee ≤ maxFee`.
// ---------------------------------------------------------------------------

/** V2 payload hash: `sha256(DOMAIN_V2 ‖ opTag ‖ parts…)`. */
export async function buildAuthorizationPayloadV2(opTag: number, parts: Uint8Array[]): Promise<Uint8Array> {
  return hashSha256(concat(DOMAIN_V2, new Uint8Array([opTag & 0xff]), ...parts));
}

/** V2 WITHDRAW_SOL payload. */
export async function buildWithdrawPayloadV2(
  accountId32: Uint8Array,
  nonce: bigint,
  amount: bigint,
  destination: PublicKey,
  expiry: number,
  maxFeeLamports: bigint,
  feePolicyVersion: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV2(OP.withdrawSol, [
    accountId32, u64le(nonce), u64le(amount), destination.toBytes(), i64le(expiry),
    u64le(maxFeeLamports), u16le(feePolicyVersion),
  ]);
}

/** V2 WITHDRAW_TOKEN payload (also binds the debited source ATA). */
export async function buildWithdrawTokenPayloadV2(
  accountId32: Uint8Array,
  nonce: bigint,
  amount: bigint,
  destinationAta: PublicKey,
  expiry: number,
  maxFeeLamports: bigint,
  feePolicyVersion: number,
  sourceAta: PublicKey,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV2(OP.withdrawToken, [
    accountId32, u64le(nonce), u64le(amount), destinationAta.toBytes(), i64le(expiry),
    u64le(maxFeeLamports), u16le(feePolicyVersion), sourceAta.toBytes(),
  ]);
}

/** V2 INITIALIZE payload (domain-free: op-tag ‖ account ‖ authority). */
export async function buildInitializePayloadV2(
  accountId32: Uint8Array,
  authorityCompressed: Uint8Array,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV2(OP.initialize, [accountId32, authorityCompressed]);
}

/** V2 ACTIVATE payload (binds the fee cap; domain-free). */
export async function buildActivatePayloadV2(
  accountId32: Uint8Array,
  authorityCompressed: Uint8Array,
  maxFeeLamports: bigint,
  feePolicyVersion: number,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV2(OP.activate, [
    accountId32, authorityCompressed, u64le(maxFeeLamports),
    u16le(feePolicyVersion), i64le(expiry),
  ]);
}

/** V2 UPDATE_AUTHORITY payload. */
export async function buildUpdateAuthorityPayloadV2(
  accountId32: Uint8Array,
  nonce: bigint,
  newAuthorityCompressed: Uint8Array,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV2(OP.updateAuthority, [
    accountId32, u64le(nonce), newAuthorityCompressed, i64le(expiry),
  ]);
}

/** V2 CLOSE payload. */
export async function buildClosePayloadV2(
  accountId32: Uint8Array,
  nonce: bigint,
  destination: PublicKey,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV2(OP.close, [
    accountId32, u64le(nonce), destination.toBytes(), i64le(expiry),
  ]);
}

// ---------------------------------------------------------------------------
// V3 builders (canonical — see contracts/WHITEPAPER.md §§2, 6).
// Same account/op binding as V2, but fee amounts are gone from payloads: the
// user authorizes the intent plus a `feePolicyVersion` only. The backend attests
// `networkFee` at submit time; the program recomputes `protocolFee` from the
// immutable policy table and enforces the split on-chain.
// ---------------------------------------------------------------------------

/** V3 payload hash: `sha256(DOMAIN_V3 ‖ opTag ‖ parts…)`. */
export async function buildAuthorizationPayloadV3(opTag: number, parts: Uint8Array[]): Promise<Uint8Array> {
  return hashSha256(concat(DOMAIN_V3, new Uint8Array([opTag & 0xff]), ...parts));
}

/** V3 WITHDRAW_SOL payload (no fee amounts — policy version only). */
export async function buildWithdrawPayloadV3(
  accountId32: Uint8Array,
  nonce: bigint,
  amount: bigint,
  destination: PublicKey,
  expiry: number,
  feePolicyVersion: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP.withdrawSol, [
    accountId32, u64le(nonce), u64le(amount), destination.toBytes(), i64le(expiry),
    u16le(feePolicyVersion),
  ]);
}

/** V3 WITHDRAW_TOKEN payload (also binds the debited source ATA). */
export async function buildWithdrawTokenPayloadV3(
  accountId32: Uint8Array,
  nonce: bigint,
  amount: bigint,
  destinationAta: PublicKey,
  expiry: number,
  feePolicyVersion: number,
  sourceAta: PublicKey,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP.withdrawToken, [
    accountId32, u64le(nonce), u64le(amount), destinationAta.toBytes(), i64le(expiry),
    u16le(feePolicyVersion), sourceAta.toBytes(),
  ]);
}

/** V3 INITIALIZE payload (domain-free: op-tag ‖ account ‖ authority). */
export async function buildInitializePayloadV3(
  accountId32: Uint8Array,
  authorityCompressed: Uint8Array,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP.initialize, [accountId32, authorityCompressed]);
}

/** V3 ACTIVATE payload (binds the fee policy; domain-free). */
export async function buildActivatePayloadV3(
  accountId32: Uint8Array,
  authorityCompressed: Uint8Array,
  feePolicyVersion: number,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP.activate, [
    accountId32, authorityCompressed,
    u16le(feePolicyVersion), i64le(expiry),
  ]);
}

/** V3 UPDATE_AUTHORITY payload. */
export async function buildUpdateAuthorityPayloadV3(
  accountId32: Uint8Array,
  nonce: bigint,
  newAuthorityCompressed: Uint8Array,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP.updateAuthority, [
    accountId32, u64le(nonce), newAuthorityCompressed, i64le(expiry),
  ]);
}

/** V3 CLOSE payload.
 * @deprecated ANT-866 B1: immediate close (disc 4) is permanently disabled
 * (`CloseDeprecated`) — teardown routes through the close-grace builders
 * below. Retained for decoder/indexer reference only.
 */
export async function buildClosePayloadV3(
  accountId32: Uint8Array,
  nonce: bigint,
  destination: PublicKey,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP.close, [
    accountId32, u64le(nonce), destination.toBytes(), i64le(expiry),
  ]);
}

/** ANT-866 B1 close-request payload: `op 33 ‖ account_id ‖ nonce ‖ destination ‖ expiry` (V3 domain). */
export async function buildCloseRequestPayload(
  accountId32: Uint8Array,
  nonce: bigint,
  destination: PublicKey,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP_CLOSE.request, [
    accountId32, u64le(nonce), destination.toBytes(), i64le(expiry),
  ]);
}

/** ANT-866 B1 close-cancel payload: `op 34 ‖ account_id ‖ nonce ‖ expiry` (V3 domain). */
export async function buildCloseCancelPayload(
  accountId32: Uint8Array,
  nonce: bigint,
  expiry: number,
): Promise<Uint8Array> {
  return buildAuthorizationPayloadV3(OP_CLOSE.cancel, [
    accountId32, u64le(nonce), i64le(expiry),
  ]);
}

/**
 * Canonical execute-call bytes: `target ‖ meta_count u8 ‖ metas(addr32 ‖ flags u8) ‖
 * data_len u16 ‖ data`. The program hashes exactly this region as `call_hash`;
 * serialize once here, reuse for the payload and the instruction.
 */
export function serializeExecuteCall(
  target: PublicKey,
  metas: ExecuteMeta[],
  data: Uint8Array,
): Uint8Array {
  if (metas.length > MAX_EXECUTE_METAS) throw new Error(`too many execute metas (${metas.length})`);
  if (data.length > MAX_EXECUTE_DATA) throw new Error(`execute data too large (${data.length})`);
  const parts: (Uint8Array | number[])[] = [target.toBytes(), [metas.length & 0xff]];
  for (const m of metas) {
    parts.push(m.address.toBytes(), [(m.writable ? EXECUTE_FLAG.writable : 0) | (m.signer ? EXECUTE_FLAG.signer : 0)]);
  }
  return concat(...parts, u16le(data.length), data);
}

/** `call_hash` for an execute: `sha256` over the canonical call bytes. */
export async function executeCallHash(
  target: PublicKey,
  metas: ExecuteMeta[],
  data: Uint8Array,
): Promise<Uint8Array> {
  return hashSha256(serializeExecuteCall(target, metas, data));
}

export interface ExecuteBatchCall {
  target: PublicKey;
  metas: ExecuteMeta[];
  data: Uint8Array;
}

export const MAX_BATCH_CALLS = 8;
export const MAX_BATCH_METAS = 128;

/** Canonical batch call bytes: `call_count u8 ‖ each serializeExecuteCall`. */
export function serializeExecuteBatch(calls: ExecuteBatchCall[]): Uint8Array {
  if (calls.length === 0 || calls.length > MAX_BATCH_CALLS) throw new Error(`invalid batch call count (${calls.length})`);
  let metas = 0;
  let data = 0;
  const parts: (Uint8Array | number[])[] = [[calls.length & 0xff]];
  for (const call of calls) {
    metas += call.metas.length;
    data += call.data.length;
    parts.push(serializeExecuteCall(call.target, call.metas, call.data));
  }
  if (metas > MAX_BATCH_METAS) throw new Error(`too many batch metas (${metas})`);
  if (data > MAX_EXECUTE_DATA) throw new Error(`batch data too large (${data})`);
  return concat(...parts);
}

/** `call_hash` for a batch execute: `sha256` over the canonical batch bytes. */
export async function executeBatchCallHash(calls: ExecuteBatchCall[]): Promise<Uint8Array> {
  return hashSha256(serializeExecuteBatch(calls));
}

/** V4 batch EXECUTE payload: op-tag 36 ‖ account ‖ nonce ‖ expiry ‖ policy ‖ max_total_fee ‖ batch_call_hash. */
export async function buildExecuteBatchPayloadV4(
  accountId32: Uint8Array,
  nonce: bigint,
  expiry: number,
  feePolicyVersion: number,
  maxTotalFee: bigint,
  callHash32: Uint8Array,
): Promise<Uint8Array> {
  if (callHash32.length !== 32) throw new Error("callHash32 must be 32 bytes");
  return buildAuthorizationPayloadV4(OP_V4.executeBatch, [
    accountId32, u64le(nonce), i64le(expiry), u16le(feePolicyVersion), u64le(maxTotalFee), callHash32,
  ]);
}

/** V3 EXECUTE payload: op-tag ‖ account ‖ nonce ‖ expiry ‖ policy ‖ call_hash (no amounts). */
export async function buildExecutePayloadV3(
  accountId32: Uint8Array,
  nonce: bigint,
  expiry: number,
  feePolicyVersion: number,
  callHash32: Uint8Array,
): Promise<Uint8Array> {
  if (callHash32.length !== 32) throw new Error("callHash32 must be 32 bytes");
  return buildAuthorizationPayloadV3(OP.execute, [
    accountId32, u64le(nonce), i64le(expiry), u16le(feePolicyVersion), callHash32,
  ]);
}

// ================= Fee policy v2 + V4 authorization (ANT-544 B1/B5, ANT-556) =================
//
// V4 payloads mirror V3 plus the trailing user-approved `max_total_fee`
// (u64 LE, base units). Layouts MUST match
// `contracts/svm/smart-account/src/instructions/*_v4.rs` byte-for-byte:
// the SDK serializes once and the program verifies the same bytes.

/** Domain-separated V4 payload hash: `sha256(DOMAIN_V4 ‖ opTag ‖ parts…)`. */
export async function buildAuthorizationPayloadV4(opTag: number, parts: Uint8Array[]): Promise<Uint8Array> {
  return hashSha256(concat(DOMAIN_V4, new Uint8Array([opTag & 0xff]), ...parts));
}

/**
 * Fee-policy v2 split (ANT-747 pure 50%; mirrors `fee::split_attested_fee`):
 * `protocolFee = floor(networkFee × bps / 10_000)`, all-bigint, floor
 * division (user-favoring), no floats. The `chainMin` parameter is retained
 * for call-site compatibility but IGNORED — the floor leg was removed
 * on-chain, so every caller settles the percentage leg only.
 */
export function splitAttestedFeeV2(
  networkFee: bigint,
  bps: number,
  _chainMin: bigint,
): { relayerFee: bigint; protocolFee: bigint; totalFee: bigint } {
  if (networkFee < 0n) throw new Error("fees must be non-negative");
  const protocolFee = (networkFee * BigInt(bps)) / 10_000n;
  return { relayerFee: networkFee, protocolFee, totalFee: networkFee + protocolFee };
}

/** SVM policy v3: `(networkFee, flat 10_000 lamports)` — mirrors `fee::split_fee_v4`. */
export function splitAttestedFeeV3(networkFee: bigint): {
  relayerFee: bigint;
  protocolFee: bigint;
  totalFee: bigint;
} {
  if (networkFee < 0n) throw new Error("fees must be non-negative");
  return {
    relayerFee: networkFee,
    protocolFee: SVM_PROTOCOL_FEE_LAMPORTS_V3,
    totalFee: networkFee + SVM_PROTOCOL_FEE_LAMPORTS_V3,
  };
}

/** Solana v2 row: `(5000 bps, 0)` — pure-percent alias, match `fee.rs`. */
export function solanaFeeV2Row(): { bps: number; chainMin: bigint } {
  return { bps: PROTOCOL_FEE_BPS_V2, chainMin: CHAIN_MIN_LAMPORTS_V2 };
}

/** V4 WITHDRAW_SOL payload: op-tag ‖ account ‖ nonce ‖ amount ‖ destination ‖ expiry ‖ policy ‖ max_total_fee. */
export async function buildWithdrawSolPayloadV4(args: {
  accountId32: Uint8Array;
  nonce: bigint;
  amount: bigint;
  destination: PublicKey;
  expiry: number;
  feePolicyVersion: number;
  maxTotalFee: bigint;
}): Promise<Uint8Array> {
  return buildAuthorizationPayloadV4(OP_V4.withdrawSol, [
    args.accountId32, u64le(args.nonce), u64le(args.amount), args.destination.toBytes(),
    i64le(args.expiry), u16le(args.feePolicyVersion), u64le(args.maxTotalFee),
  ]);
}

/** V4 WITHDRAW_TOKEN payload: as above + destination_ata, then source_ata (matches program order). */
export async function buildWithdrawTokenPayloadV4(args: {
  accountId32: Uint8Array;
  nonce: bigint;
  amount: bigint;
  destinationAta: PublicKey;
  expiry: number;
  feePolicyVersion: number;
  maxTotalFee: bigint;
  sourceAta: PublicKey;
}): Promise<Uint8Array> {
  return buildAuthorizationPayloadV4(OP_V4.withdrawToken, [
    args.accountId32, u64le(args.nonce), u64le(args.amount), args.destinationAta.toBytes(),
    i64le(args.expiry), u16le(args.feePolicyVersion), u64le(args.maxTotalFee), args.sourceAta.toBytes(),
  ]);
}

/** V4 EXECUTE payload: op-tag ‖ account ‖ nonce ‖ expiry ‖ policy ‖ max_total_fee ‖ call_hash. */
export async function buildExecutePayloadV4(
  accountId32: Uint8Array,
  nonce: bigint,
  expiry: number,
  feePolicyVersion: number,
  maxTotalFee: bigint,
  callHash32: Uint8Array,
): Promise<Uint8Array> {
  if (callHash32.length !== 32) throw new Error("callHash32 must be 32 bytes");
  return buildAuthorizationPayloadV4(OP_V4.execute, [
    accountId32, u64le(nonce), i64le(expiry), u16le(feePolicyVersion), u64le(maxTotalFee), callHash32,
  ]);
}

/** V4 ACTIVATE payload: op-tag ‖ account ‖ authority ‖ policy ‖ max_total_fee ‖ expiry. */
export async function buildActivatePayloadV4(
  accountId32: Uint8Array,
  authorityCompressed: Uint8Array,
  feePolicyVersion: number,
  maxTotalFee: bigint,
  expiry: number,
): Promise<Uint8Array> {
  if (authorityCompressed.length !== 33) throw new Error("authority must be the 33-byte compressed pubkey");
  return buildAuthorizationPayloadV4(OP_V4.activate, [
    accountId32, authorityCompressed, u16le(feePolicyVersion), u64le(maxTotalFee), i64le(expiry),
  ]);
}

// ---------------------------------------------------------------------------
// V5 payloads (ANT-868 B4 proving slice): tails mirror each V3/V4 sibling
// (update_authority = V3 tail; execute = V4 fee-capped tail with max_total_fee),
// with the runtime `programId` (32 bytes) + baked `clusterId` (32 bytes, the
// cluster's genesis hash) bound right after the op-tag. Layouts MUST match
// `contracts/svm/smart-account/src/instructions/{update_authority_v5,execute_v5}.rs`
// byte-for-byte: the SDK serializes once and the program verifies the same bytes.
// ---------------------------------------------------------------------------

/** V5 payload hash: `sha256(DOMAIN_V5 ‖ opTag ‖ programId ‖ clusterId ‖ parts…)`. */
export async function buildAuthorizationPayloadV5(
  opTag: number,
  programId32: Uint8Array,
  clusterId32: Uint8Array,
  parts: Uint8Array[],
): Promise<Uint8Array> {
  if (programId32.length !== 32) throw new Error("programId32 must be 32 bytes");
  if (clusterId32.length !== 32) throw new Error("clusterId32 must be 32 bytes");
  return hashSha256(concat(DOMAIN_V5, new Uint8Array([opTag & 0xff]), programId32, clusterId32, ...parts));
}

/** V5 UPDATE_AUTHORITY payload: op-tag ‖ program ‖ cluster ‖ account ‖ nonce ‖ newAuthority ‖ expiry. */
export async function buildUpdateAuthorityPayloadV5(
  programId32: Uint8Array,
  clusterId32: Uint8Array,
  accountId32: Uint8Array,
  nonce: bigint,
  newAuthorityCompressed: Uint8Array,
  expiry: number,
): Promise<Uint8Array> {
  if (newAuthorityCompressed.length !== 33) throw new Error("new authority must be the 33-byte compressed pubkey");
  return buildAuthorizationPayloadV5(OP_V5.updateAuthority, programId32, clusterId32, [
    accountId32, u64le(nonce), newAuthorityCompressed, i64le(expiry),
  ]);
}

/** V5 EXECUTE payload: op-tag ‖ program ‖ cluster ‖ account ‖ nonce ‖ expiry ‖ policy ‖ max_total_fee ‖ callHash.
 * Mirrors V4 `buildExecutePayloadV4` (fee cap bound after policy) + V5 program/cluster binding. */
export async function buildExecutePayloadV5(
  programId32: Uint8Array,
  clusterId32: Uint8Array,
  accountId32: Uint8Array,
  nonce: bigint,
  expiry: number,
  feePolicyVersion: number,
  maxTotalFee: bigint,
  callHash32: Uint8Array,
): Promise<Uint8Array> {
  if (callHash32.length !== 32) throw new Error("callHash32 must be 32 bytes");
  if (maxTotalFee < 0n) throw new Error("maxTotalFee must be non-negative");
  return buildAuthorizationPayloadV5(OP_V5.execute, programId32, clusterId32, [
    accountId32, u64le(nonce), i64le(expiry), u16le(feePolicyVersion), u64le(maxTotalFee), callHash32,
  ]);
}

// ================= Session layer (WHITEPAPER.md §11; EVM counterpart: §10) =================
//
// Session keys are Ed25519: the P-256 passkey authorizes registration once via
// the precompile, then gameplay authorization is the session keypair signing
// the transaction envelope plus on-chain record checks. Layouts MUST match
// `contracts/svm/smart-account/src/instructions/{register_session,session_execute,revoke_session,close_session}.rs`.

/** Session-grant domain (canonical). Disjoint from every SMART_ACCOUNT domain. */
export const DOMAIN_SESSION = fromAscii("PID|SOLANA|SESSION|v1");
/** V5 session-grant domain (ANT-868 B4, reserved): no instruction verifies
 * under it yet — the session-path migration binds program/cluster here. */
export const DOMAIN_SESSION_V2 = fromAscii("PID|SOLANA|SESSION|v2");

/** Session operation tags (match program discriminators 7-10). */
export const OP_SESSION = {
  registerSession: 7,
  sessionExecute: 8,
  revokeSession: 9,
  closeSession: 10,
} as const;

/** Session instruction discriminators (must match `src/instructions/mod.rs`). */
export const IX_SESSION = {
  registerSession: 7,
  sessionExecute: 8,
  revokeSession: 9,
  closeSession: 10,
} as const;

/** Session record length — match `state.rs::SESSION_STATE_LEN` (v2, ANT-863 B3). */
export const SESSION_STATE_LEN = 206;
/** Maximum session lifetime, seconds (24h) — match `auth::SESSION_MAX_TTL_SECS`. */
export const SESSION_MAX_TTL_SECS = 86_400;
/** Session inactivity timeout, seconds (30min) — match `auth::SESSION_INACTIVITY_SECS`. */
export const SESSION_INACTIVITY_SECS = 1_800;

/** Session-execute meta flags (bit 0 = writable, bit 1 = session-PDA-signer). */
export const SESSION_FLAG = { writable: 1, sessionSigner: 2 } as const;

/** Session-execute bounds — match `session_execute.rs` (tx size binds first). */
export const MAX_SESSION_METAS = 32;
export const MAX_SESSION_DATA = 1_024;
export const MAX_PROTECTED = 8;

/** BPF upgradeable loader (ProgramData derivation + owner check). */
export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** Derive the session PDA.
 *
 * B1 (ANT-866): seeds are `["peridot_id", "session", account_id,
 * sha256(authority), session_pubkey]` — sessions are namespaced per vault so
 * a session granted under one key is unusable from another vault.
 * @deprecated Keyless form yields addresses that no longer exist. Pass the
 * 33-byte vault authority — retained for indexers only.
 */
export function deriveSessionAddress(
  accountId32: Uint8Array,
  sessionPubkey: PublicKey,
  programId?: PublicKey,
): { address: PublicKey; bump: number };
export function deriveSessionAddress(
  accountId32: Uint8Array,
  authority: Uint8Array,
  sessionPubkey: PublicKey,
  programId?: PublicKey,
): { address: PublicKey; bump: number };
export function deriveSessionAddress(
  accountId32: Uint8Array,
  authorityOrSession: Uint8Array | PublicKey,
  sessionOrProgram?: PublicKey,
  programId: PublicKey = PID_PROGRAM_ID,
): { address: PublicKey; bump: number } {
  if (accountId32.length !== 32) throw new Error("accountId32 must be 32 bytes");
  let authority: Uint8Array | undefined;
  let sessionPubkey: PublicKey;
  if (authorityOrSession instanceof PublicKey) {
    sessionPubkey = authorityOrSession;
    if (sessionOrProgram) programId = sessionOrProgram;
  } else {
    authority = authorityOrSession;
    if (!sessionOrProgram) throw new Error("bound session derivation needs the session pubkey");
    sessionPubkey = sessionOrProgram;
  }
  const seeds: Uint8Array[] = [Buffer.from("peridot_id"), Buffer.from("session"), accountId32 as unknown as Buffer];
  if (authority) {
    if (authority.length !== 33) throw new Error("vault authority must be 33 bytes");
    seeds.push(vaultKeyHash(authority) as unknown as Buffer);
  }
  seeds.push(sessionPubkey.toBytes() as unknown as Buffer);
  const [address, bump] = PublicKey.findProgramAddressSync(seeds, programId);
  return { address, bump };
}

/** Derive the close-ticket PDA: `["peridot_id", "close", account_id, sha256(authority)]`. */
export function deriveTicketAddress(
  accountId32: Uint8Array,
  authority: Uint8Array,
  programId: PublicKey = PID_PROGRAM_ID,
): { address: PublicKey; bump: number } {
  if (accountId32.length !== 32) throw new Error("accountId32 must be 32 bytes");
  if (authority.length !== 33) throw new Error("vault authority must be 33 bytes");
  const [address, bump] = PublicKey.findProgramAddressSync(
    [Buffer.from("peridot_id"), Buffer.from("close"), accountId32 as unknown as Buffer, vaultKeyHash(authority) as unknown as Buffer],
    programId,
  );
  return { address, bump };
}

/** Derive the tombstone PDA: `["peridot_id", "tombstone", account_id]` (keyed by pid only). */
export function deriveTombstoneAddress(
  accountId32: Uint8Array,
  programId: PublicKey = PID_PROGRAM_ID,
): { address: PublicKey; bump: number } {
  if (accountId32.length !== 32) throw new Error("accountId32 must be 32 bytes");
  const [address, bump] = PublicKey.findProgramAddressSync(
    [Buffer.from("peridot_id"), Buffer.from("tombstone"), accountId32 as unknown as Buffer],
    programId,
  );
  return { address, bump };
}

/** Derive a game's ProgramData address: PDA [program_id] under the upgradeable loader. */
export function deriveProgramDataAddress(programId: PublicKey): { address: PublicKey; bump: number } {
  const [address, bump] = PublicKey.findProgramAddressSync(
    [programId.toBytes() as unknown as Buffer],
    BPF_LOADER_UPGRADEABLE,
  );
  return { address, bump };
}

/** Guardian recovery SET_GUARDIAN payload: `op 38 ‖ account_id ‖ nonce ‖
 * guardian [32] ‖ expiry` (V3 domain; matches `set_guardian.rs`). */
export async function buildSetGuardianPayloadV3(
  accountId32: Uint8Array,
  nonce: bigint,
  guardian32: Uint8Array,
  expiry: number,
): Promise<Uint8Array> {
  if (accountId32.length !== 32) throw new Error("accountId32 must be 32 bytes");
  if (guardian32.length !== 32) throw new Error("guardian must be 32 bytes");
  return buildAuthorizationPayloadV3(OP_RECOVERY.setGuardian, [
    accountId32, u64le(nonce), guardian32, i64le(expiry),
  ]);
}

/** Guardian recovery CANCEL_RECOVERY payload: `op 40 ‖ account_id ‖ nonce ‖
 * expiry` (V3 domain; matches `cancel_recovery.rs`). */
export async function buildCancelRecoveryPayloadV3(
  accountId32: Uint8Array,
  nonce: bigint,
  expiry: number,
): Promise<Uint8Array> {
  if (accountId32.length !== 32) throw new Error("accountId32 must be 32 bytes");
  return buildAuthorizationPayloadV3(OP_RECOVERY.cancelRecovery, [
    accountId32, u64le(nonce), i64le(expiry),
  ]);
}

/** Derive the guardian-config PDA:
 * `["peridot_id", "guardian", account_id, sha256(authority)]`. */
export function deriveGuardianConfigAddress(
  accountId32: Uint8Array,
  authority: Uint8Array,
  programId: PublicKey = PID_PROGRAM_ID,
): { address: PublicKey; bump: number } {
  if (accountId32.length !== 32) throw new Error("accountId32 must be 32 bytes");
  if (authority.length !== 33) throw new Error("vault authority must be 33 bytes");
  const [address, bump] = PublicKey.findProgramAddressSync(
    [Buffer.from("peridot_id"), Buffer.from("guardian"), accountId32 as unknown as Buffer, vaultKeyHash(authority) as unknown as Buffer],
    programId,
  );
  return { address, bump };
}

/** Derive the recovery-ticket PDA:
 * `["peridot_id", "recovery", account_id, sha256(authority)]`. */
export function deriveRecoveryTicketAddress(
  accountId32: Uint8Array,
  authority: Uint8Array,
  programId: PublicKey = PID_PROGRAM_ID,
): { address: PublicKey; bump: number } {
  if (accountId32.length !== 32) throw new Error("accountId32 must be 32 bytes");
  if (authority.length !== 33) throw new Error("vault authority must be 33 bytes");
  const [address, bump] = PublicKey.findProgramAddressSync(
    [Buffer.from("peridot_id"), Buffer.from("recovery"), accountId32 as unknown as Buffer, vaultKeyHash(authority) as unknown as Buffer],
    programId,
  );
  return { address, bump };
}

/** Session-grant payload hash: `sha256(DOMAIN_SESSION ‖ opTag ‖ parts…)` (challenge). */
export async function buildSessionPayload(opTag: number, parts: Uint8Array[]): Promise<Uint8Array> {
  return hashSha256(concat(DOMAIN_SESSION, new Uint8Array([opTag & 0xff]), ...parts));
}

function u8le(v: number): Uint8Array {
  return new Uint8Array([v & 0xff]);
}

/** REGISTER_SESSION payload: op ‖ account ‖ nonce ‖ session_key ‖ program ‖ expires_at ‖ rec. */
export async function buildRegisterSessionPayload(args: {
  accountId32: Uint8Array;
  nonce: bigint;
  sessionPubkey: PublicKey;
  allowedProgram: PublicKey;
  expiresAt: number;
  recordedHasAuthority: boolean;
  recordedAuthority: Uint8Array;
  recordedSlot: bigint;
  expiry: number;
}): Promise<Uint8Array> {
  if (args.recordedAuthority.length !== 32) throw new Error("recordedAuthority must be 32 bytes");
  return buildSessionPayload(OP_SESSION.registerSession, [
    args.accountId32,
    u64le(args.nonce),
    args.sessionPubkey.toBytes(),
    args.allowedProgram.toBytes(),
    i64le(args.expiresAt),
    u8le(args.recordedHasAuthority ? 1 : 0),
    args.recordedAuthority,
    u64le(args.recordedSlot),
    i64le(args.expiry),
  ]);
}

/** REVOKE_SESSION payload: op ‖ account ‖ session_key ‖ nonce ‖ expiry. */
export async function buildRevokeSessionPayload(args: {
  accountId32: Uint8Array;
  sessionPubkey: PublicKey;
  nonce: bigint;
  expiry: number;
}): Promise<Uint8Array> {
  return buildSessionPayload(OP_SESSION.revokeSession, [
    args.accountId32,
    args.sessionPubkey.toBytes(),
    u64le(args.nonce),
    i64le(args.expiry),
  ]);
}

/** CLOSE_SESSION payload: op ‖ account ‖ session_key ‖ destination ‖ nonce ‖ expiry. */
export async function buildCloseSessionPayload(args: {
  accountId32: Uint8Array;
  sessionPubkey: PublicKey;
  destination: PublicKey;
  nonce: bigint;
  expiry: number;
}): Promise<Uint8Array> {
  return buildSessionPayload(OP_SESSION.closeSession, [
    args.accountId32,
    args.sessionPubkey.toBytes(),
    args.destination.toBytes(),
    u64le(args.nonce),
    i64le(args.expiry),
  ]);
}

/** One bound account of a session gameplay call. */
export interface SessionMeta {
  address: PublicKey;
  writable: boolean;
  /** True only for the session PDA itself (the delegation proof). */
  sessionSigner: boolean;
}

/** Serialize session-execute metas: `meta_count u8 ‖ metas(addr32 ‖ flags u8)`. */
export function serializeSessionMetas(metas: SessionMeta[]): Uint8Array {
  if (metas.length === 0 || metas.length > MAX_SESSION_METAS) {
    throw new Error(`session metas must be 1..${MAX_SESSION_METAS}`);
  }
  const parts: (Uint8Array | number[])[] = [[metas.length & 0xff]];
  for (const m of metas) {
    parts.push(m.address.toBytes(), [(m.writable ? SESSION_FLAG.writable : 0) | (m.sessionSigner ? SESSION_FLAG.sessionSigner : 0)]);
  }
  return concat(...parts);
}

export { Bytes };