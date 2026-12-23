// Vault builders: WP4 InitTreasury program/ProgramData accounts, WP6 addAdmin
// on-curve gate, WP1 V5 execute fee-cap layout. Runs against BUILT package.
import { test } from "node:test";
import assert from "node:assert/strict";
import pkg from "../dist/index.js";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";

const {
  buildInitTreasuryInstruction,
  buildAddAdminInstruction,
  buildExecuteInstructionV5,
  deriveProgramDataAddress,
  deriveRevenueConfigPda,
  deriveTreasuryPda,
  serializeExecuteCall,
  PID_PROGRAM_ID,
  u16le,
  u64le,
  i64le,
} = pkg;

test("InitTreasury includes program + ProgramData accounts (WP4)", () => {
  const initer = Keypair.generate().publicKey;
  const ix = buildInitTreasuryInstruction(initer, initer, PID_PROGRAM_ID);
  const [config] = deriveRevenueConfigPda(PID_PROGRAM_ID);
  const [treasury] = deriveTreasuryPda(PID_PROGRAM_ID);
  const { address: programData } = deriveProgramDataAddress(PID_PROGRAM_ID);
  assert.equal(ix.keys.length, 6);
  assert.ok(ix.keys[0].pubkey.equals(initer) && ix.keys[0].isSigner && ix.keys[0].isWritable);
  assert.ok(ix.keys[1].pubkey.equals(config));
  assert.ok(ix.keys[2].pubkey.equals(treasury));
  assert.ok(ix.keys[3].pubkey.equals(SystemProgram.programId));
  assert.ok(ix.keys[4].pubkey.equals(PID_PROGRAM_ID));
  assert.ok(ix.keys[5].pubkey.equals(programData));
  assert.deepEqual(Array.from(ix.data.subarray(0, 1)), [15]);
  assert.deepEqual(Array.from(ix.data.subarray(1)), Array.from(initer.toBytes()));
});

test("addAdmin rejects PDA/off-curve and zero addresses, accepts on-curve (WP6)", () => {
  const admin = Keypair.generate().publicKey;
  const [pda] = PublicKey.findProgramAddressSync([Buffer.from("config")], PID_PROGRAM_ID);
  assert.throws(() => buildAddAdminInstruction(admin, pda), /on-curve/);
  assert.throws(() => buildAddAdminInstruction(admin, new PublicKey(Buffer.alloc(32, 0))), /zero/);
  const next = Keypair.generate().publicKey;
  const ix = buildAddAdminInstruction(admin, next, PID_PROGRAM_ID);
  assert.equal(ix.keys.length, 2);
  assert.equal(ix.data[0], 17);
  assert.deepEqual(Array.from(ix.data.subarray(1)), Array.from(next.toBytes()));
});

test("execute V5 encodes max_total_fee after network_fee (WP1)", () => {
  const smartAccount = Keypair.generate().publicKey;
  const relayer = Keypair.generate().publicKey;
  const target = Keypair.generate().publicKey;
  const [treasury] = deriveTreasuryPda(PID_PROGRAM_ID);
  const nonce = 7n;
  const networkFee = 100_000n;
  const maxTotalFee = 150_000n;
  const expiry = 1_700_000_000;
  const data = Buffer.from([1, 2, 3]);
  const metas = [{ address: smartAccount, writable: true, signer: true }];
  const json = Buffer.from('{"challenge":"x"}');
  const ix = buildExecuteInstructionV5(
    smartAccount, treasury, relayer, nonce, target, metas, data,
    1, networkFee, maxTotalFee, expiry, json, PID_PROGRAM_ID,
  );
  const expected = Buffer.concat([
    Buffer.from([21]),
    u64le(nonce),
    Buffer.from(serializeExecuteCall(target, metas, data)),
    i64le(expiry),
    u16le(1),
    u64le(networkFee),
    u64le(maxTotalFee),
    u16le(json.length),
    Buffer.from(json),
  ]);
  assert.deepEqual(Array.from(ix.data), Array.from(expected));
  // Different cap shifts the encoded bytes.
  const ix2 = buildExecuteInstructionV5(
    smartAccount, treasury, relayer, nonce, target, metas, data,
    1, networkFee, maxTotalFee + 1n, expiry, json, PID_PROGRAM_ID,
  );
  assert.notDeepEqual(Array.from(ix.data), Array.from(ix2.data));
});
