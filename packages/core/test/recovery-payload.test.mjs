// Guardian time-lock recovery: V3 payload vectors + PDA derivation parity
// (program state.rs / set_guardian.rs / cancel_recovery.rs / initiate_recovery.rs).
// Runs against the BUILT package: `node --test test/*.test.mjs` from packages/core.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import {
  buildSetGuardianPayloadV3,
  buildCancelRecoveryPayloadV3,
  deriveGuardianConfigAddress,
  deriveRecoveryTicketAddress,
  vaultKeyHash,
  DOMAIN_V3,
  OP_RECOVERY,
  IX_RECOVERY,
  RECOVERY_DELAY_SECS,
  GUARDIAN_CONFIG_LEN,
  RECOVERY_TICKET_LEN,
  sha256Sync,
  u16le,
  u64le,
  i64le,
  PID_PROGRAM_ID,
} from "../dist/index.js";

const accountId = Buffer.alloc(32, 0x22);
const nonce = 7n;
const expiry = 1_700_000_300;
const guardian = Buffer.alloc(32, 0x44);

test("recovery discriminants, op-tags and layout constants pinned", () => {
  assert.deepEqual(IX_RECOVERY, { setGuardian: 38, initiateRecovery: 39, cancelRecovery: 40, finalizeRecovery: 41 });
  assert.deepEqual(OP_RECOVERY, { setGuardian: 38, cancelRecovery: 40 });
  assert.equal(RECOVERY_DELAY_SECS, 259_200);
  assert.equal(GUARDIAN_CONFIG_LEN, 34);
  assert.equal(RECOVERY_TICKET_LEN, 76);
});

test("setGuardian V3 payload: op 38 || account || nonce || guardian || expiry", async () => {
  const payload = await buildSetGuardianPayloadV3(accountId, nonce, guardian, expiry);
  const ref = sha256Sync(Buffer.concat([
    DOMAIN_V3, Buffer.from([38]), accountId, u64le(nonce), guardian, i64le(expiry),
  ]));
  assert.deepEqual(Buffer.from(payload), Buffer.from(ref));
  // Guardian bytes are bound (no substitution).
  const other = await buildSetGuardianPayloadV3(accountId, nonce, Buffer.alloc(32, 0x45), expiry);
  assert.notDeepEqual(Buffer.from(payload), Buffer.from(other));
  // Domain separation: same fields under an explicit V3 builder with op 38 match.
  await assert.rejects(() => buildSetGuardianPayloadV3(accountId, nonce, Buffer.alloc(31), expiry), /32 bytes/);
});

test("cancelRecovery V3 payload: op 40 || account || nonce || expiry", async () => {
  const payload = await buildCancelRecoveryPayloadV3(accountId, nonce, expiry);
  const ref = sha256Sync(Buffer.concat([
    DOMAIN_V3, Buffer.from([40]), accountId, u64le(nonce), i64le(expiry),
  ]));
  assert.deepEqual(Buffer.from(payload), Buffer.from(ref));
  const other = await buildCancelRecoveryPayloadV3(accountId, nonce + 1n, expiry);
  assert.notDeepEqual(Buffer.from(payload), Buffer.from(other));
});

test("guardian / recovery PDAs derive from account_id + sha256(authority)", () => {
  const authority = Buffer.alloc(33, 0x09);
  const kh = vaultKeyHash(authority);
  const [g] = PublicKey.findProgramAddressSync(
    [Buffer.from("peridot_id"), Buffer.from("guardian"), accountId, kh],
    PID_PROGRAM_ID,
  );
  const [r] = PublicKey.findProgramAddressSync(
    [Buffer.from("peridot_id"), Buffer.from("recovery"), accountId, kh],
    PID_PROGRAM_ID,
  );
  assert.ok(deriveGuardianConfigAddress(accountId, authority).address.equals(g));
  assert.ok(deriveRecoveryTicketAddress(accountId, authority).address.equals(r));
  // Distinct namespaces.
  assert.ok(!deriveGuardianConfigAddress(accountId, authority).address.equals(r));
  assert.throws(() => deriveGuardianConfigAddress(accountId, Buffer.alloc(32)), /33 bytes/);
});
