// EVM V4 payload builders: feeRecipient binding (execute / 7579 / activation)
// and guardian time-lock recovery tags (DOMAIN_V3, OP 0x17/0x18).
// Runs against the BUILT package (`pretest` builds).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addressToBytes,
  beUint,
  buildActivateV4Payload,
  buildCancelRecoveryPayload,
  buildEvmPermissionPayload,
  buildExecuteV4Payload,
  buildExec7579PayloadV4,
  buildSetGuardianPayload,
  concat,
  DOMAIN_EVM_PERM_V2,
  DOMAIN_EVM_V3,
  DOMAIN_EVM_V4,
  keccak256,
  OP_EVM,
  OP_PERM,
} from "../dist/evm.js";

const CHAIN = 97n;
const ACCOUNT = "0x1111111111111111111111111111111111111111";
const TARGET = "0x2222222222222222222222222222222222222222";
const FACTORY = "0x3333333333333333333333333333333333333333";
const FEE = "0x4444444444444444444444444444444444444444";
const OTHER = "0x5555555555555555555555555555555555555555";
const GUARDIAN = "0x6666666666666666666666666666666666666666";
const DATA_HASH = new Uint8Array(32).fill(0xaa);

describe("EVM V4 feeRecipient-bound payloads", () => {
  it("buildExecuteV4Payload appends feeRecipient after maxTotalFee", () => {
    const args = {
      chainId: CHAIN, account: ACCOUNT, nonce: 7n, target: TARGET, value: 5n,
      dataHash: DATA_HASH, deadline: 1_000_300n, feePolicyVersion: 2, maxTotalFee: 1000n,
      feeRecipient: FEE,
    };
    const expected = keccak256(concat(
      DOMAIN_EVM_V4, new Uint8Array([OP_EVM.execute]),
      beUint(CHAIN, 32), addressToBytes(ACCOUNT), beUint(7n, 8), addressToBytes(TARGET),
      beUint(5n, 32), DATA_HASH, beUint(1_000_300n, 8), beUint(2, 2), beUint(1000n, 32),
      addressToBytes(FEE),
    ));
    assert.deepEqual(buildExecuteV4Payload(args), expected);
    const other = buildExecuteV4Payload({ ...args, feeRecipient: OTHER });
    assert.notDeepEqual(other, expected);
  });

  it("buildActivateV4Payload appends feeRecipient after factory", () => {
    const salt = new Uint8Array(32).fill(1);
    const x = new Uint8Array(32).fill(2);
    const y = new Uint8Array(32).fill(3);
    const args = {
      salt, x, y, feePolicyVersion: 2, maxTotalFee: 500n, deadline: 1_000_300n,
      chainId: CHAIN, factory: FACTORY, feeRecipient: FEE,
    };
    const expected = keccak256(concat(
      DOMAIN_EVM_V4, new Uint8Array([OP_EVM.activate]), salt, x, y,
      beUint(2, 2), beUint(500n, 32), beUint(1_000_300n, 8), beUint(CHAIN, 32),
      addressToBytes(FACTORY), addressToBytes(FEE),
    ));
    assert.deepEqual(buildActivateV4Payload(args), expected);
    assert.notDeepEqual(buildActivateV4Payload({ ...args, feeRecipient: OTHER }), expected);
  });

  it("buildExec7579PayloadV4 appends feeRecipient after maxTotalFee", () => {
    const args = {
      chainId: CHAIN, account: ACCOUNT, nonce: 0n, target: TARGET, value: 0n,
      dataHash: DATA_HASH, deadline: 1_000_300n, feePolicyVersion: 1, maxTotalFee: 10n,
      feeRecipient: FEE,
    };
    const expected = buildEvmPermissionPayload(OP_PERM.exec7579, [
      beUint(CHAIN, 32), addressToBytes(ACCOUNT), beUint(0n, 8), addressToBytes(TARGET),
      beUint(0n, 32), DATA_HASH, beUint(1_000_300n, 8), beUint(1, 2), beUint(10n, 32),
      addressToBytes(FEE),
    ], DOMAIN_EVM_PERM_V2);
    assert.deepEqual(buildExec7579PayloadV4(args), expected);
    assert.notDeepEqual(buildExec7579PayloadV4({ ...args, feeRecipient: OTHER }), expected);
  });
});

describe("guardian recovery payloads (DOMAIN_V3)", () => {
  it("buildSetGuardianPayload matches DOMAIN_V3 ‖ 0x17 ‖ chainid ‖ account ‖ nonce ‖ guardian ‖ deadline", () => {
    const args = { chainId: CHAIN, account: ACCOUNT, nonce: 3n, newGuardian: GUARDIAN, deadline: 1_000_300n };
    const expected = keccak256(concat(
      DOMAIN_EVM_V3, new Uint8Array([0x17]),
      beUint(CHAIN, 32), addressToBytes(ACCOUNT), beUint(3n, 8),
      addressToBytes(GUARDIAN), beUint(1_000_300n, 8),
    ));
    assert.deepEqual(buildSetGuardianPayload(args), expected);
    assert.equal(OP_EVM.setGuardian, 0x17);
  });

  it("buildCancelRecoveryPayload matches DOMAIN_V3 ‖ 0x18 ‖ chainid ‖ account ‖ nonce ‖ deadline", () => {
    const args = { chainId: CHAIN, account: ACCOUNT, nonce: 4n, deadline: 1_000_300n };
    const expected = keccak256(concat(
      DOMAIN_EVM_V3, new Uint8Array([0x18]),
      beUint(CHAIN, 32), addressToBytes(ACCOUNT), beUint(4n, 8), beUint(1_000_300n, 8),
    ));
    assert.deepEqual(buildCancelRecoveryPayload(args), expected);
    assert.equal(OP_EVM.cancelRecovery, 0x18);
  });
});
