// Adapter encoding regression tests: the ERC-7579 `bytes executionCalldata`
// argument must be ABI-encoded as bytes (offset + length + padded inner tuple),
// not as a bare tuple. Runs against the built package.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EvmAdapter } from "../dist/index.js";

const adapter = new EvmAdapter({}, "0x" + "11".repeat(20), "0x" + "22".repeat(20));
const address = "0x" + "33".repeat(20);
const mode = new Uint8Array(32);
const assertion = {
  authenticatorData: new Uint8Array([0xaa]),
  clientDataJSON: new Uint8Array([0xbb]),
  r: new Uint8Array(32).fill(1),
  s: new Uint8Array(32).fill(2),
};
const bodyOf = (calldata) => calldata.slice(10); // strip 0x + 4-byte selector
const word = (body, i) => body.slice(i * 64, (i + 1) * 64);

function assertBytesEnvelope(calldata, expectedFirstWord) {
  const body = bodyOf(calldata);
  assert.equal(word(body, 0), "00".repeat(32), "mode word");
  assert.equal(BigInt("0x" + word(body, 1)), 0x40n, "bytes offset word");
  const length = Number(BigInt("0x" + word(body, 2)));
  assert.ok(length > 0, "bytes length word");
  assert.equal(body.length, (3 + Math.ceil(length / 32)) * 64, "padded bytes tail");
  assert.equal(word(body, 3), expectedFirstWord, "inner tuple starts after length word");
}

test("build7579ExecuteDataV4 wraps the execution tuple in bytes", () => {
  const data = adapter.build7579ExecuteDataV4({
    mode,
    exec: {
      target: address,
      value: 0n,
      data: new Uint8Array(0),
      deadline: 1_000_300n,
      feePolicyVersion: 1,
      maxTotalFee: 100n,
      networkFee: 50n,
      feeRecipient: "0x" + "44".repeat(20),
      ...assertion,
    },
  });
  // exec7579FieldsV4 starts with the address (left-padded to 32 bytes).
  assertBytesEnvelope(data, address.slice(2).padStart(64, "0"));
});

test("buildExecuteFromExecutorDataV2 wraps the permission tuple in bytes", () => {
  const permissionId = new Uint8Array(32).fill(0xab);
  const data = adapter.buildExecuteFromExecutorDataV2({
    mode,
    exec: {
      permissionId,
      target: address,
      value: 0n,
      data: new Uint8Array(0),
      deadline: 1_000_300n,
      seq: 0n,
      feePolicyVersion: 1,
      maxTotalFee: 100n,
      networkFee: 50n,
      feeRecipient: address,
      ...assertion,
    },
  });
  assertBytesEnvelope(data, "ab".repeat(32));
});

// --- V4 feeRecipient binding (owner execute / 7579 / activation) ---
import { fromAscii, keccak256, toHex } from "@peridotvault/pid-core/dist/evm";

const sel = (sig) => toHex(keccak256(fromAscii(sig)).subarray(0, 4));
const feeRecipient = "0x" + "44".repeat(20);
const feeRecipientWord = "44".repeat(20).padStart(64, "0");
const pidHash = new Uint8Array(32).fill(0x55);
const xWord = new Uint8Array(32).fill(0x66);
const yWord = new Uint8Array(32).fill(0x77);

test("buildExecuteDataV4 encodes feeRecipient after networkFee with shifted offsets", () => {
  const data = adapter.buildExecuteDataV4({
    to: address,
    value: 0n,
    data: new Uint8Array(0),
    deadline: 1_000_300n,
    feePolicyVersion: 2,
    maxTotalFee: 100n,
    networkFee: 50n,
    feeRecipient,
    ...assertion,
  });
  const sig = "executeV4(address,uint256,bytes,uint64,uint16,uint256,uint256,address,bytes,bytes,bytes32,bytes32)";
  assert.equal(data.slice(0, 10), "0x" + sel(sig), "selector includes feeRecipient address");
  const body = bodyOf(data);
  assert.equal(word(body, 0), address.slice(2).padStart(64, "0"), "to");
  assert.equal(word(body, 7), feeRecipientWord, "feeRecipient word");
  assert.equal(BigInt("0x" + word(body, 2)), 12n * 32n, "data offset after 12 head words");
  assert.equal(BigInt("0x" + word(body, 8)), 12n * 32n + 32n, "auth offset");
});

test("buildDeployAndInitDataV4 encodes feeRecipient and 12-word head", () => {
  const data = adapter.buildDeployAndInitDataV4({
    pidHash,
    x: xWord,
    y: yWord,
    feePolicyVersion: 2,
    maxTotalFee: 100n,
    deadline: 1_000_300n,
    networkFee: 50n,
    feeRecipient,
    ...assertion,
  });
  const sig = "deployAndInitV4(bytes32,bytes32,bytes32,uint16,uint256,uint64,uint256,address,bytes,bytes,bytes32,bytes32)";
  assert.equal(data.slice(0, 10), "0x" + sel(sig), "selector includes feeRecipient address");
  const body = bodyOf(data);
  assert.equal(word(body, 7), feeRecipientWord, "feeRecipient word");
  assert.equal(BigInt("0x" + word(body, 8)), 12n * 32n, "auth offset after 12 head words");
  assert.equal(BigInt("0x" + word(body, 9)), 12n * 32n + 64n, "client offset (after 1-byte auth padded)");
});

test("build7579ExecuteDataV4 puts feeRecipient after networkFee in the inner tuple", () => {
  const data = adapter.build7579ExecuteDataV4({
    mode,
    exec: {
      target: address,
      value: 0n,
      data: new Uint8Array(0),
      deadline: 1_000_300n,
      feePolicyVersion: 2,
      maxTotalFee: 100n,
      networkFee: 50n,
      feeRecipient,
      ...assertion,
    },
  });
  const body = bodyOf(data);
  // outer: mode, bytes offset(0x40), bytes length, then inner tuple at word 3.
  assert.equal(word(body, 10), feeRecipientWord, "inner feeRecipient word after networkFee");
  assert.equal(word(body, 3 + 1), "00".repeat(32), "inner value");
  // Changing feeRecipient changes the encoding.
  const other = adapter.build7579ExecuteDataV4({
    mode,
    exec: {
      target: address, value: 0n, data: new Uint8Array(0), deadline: 1_000_300n,
      feePolicyVersion: 2, maxTotalFee: 100n, networkFee: 50n,
      feeRecipient: "0x" + "55".repeat(20), ...assertion,
    },
  });
  assert.notEqual(other, data);
});

// --- guardian time-lock recovery calldata builders ---

test("recovery calldata selectors and encoding", () => {
  const setGuardian = adapter.buildSetGuardianData({
    newGuardian: feeRecipient,
    deadline: 1_000_300n,
    ...assertion,
  });
  assert.equal(setGuardian.slice(0, 10), "0x" + sel("setGuardian(address,uint64,bytes,bytes,bytes32,bytes32)"));
  let body = bodyOf(setGuardian);
  assert.equal(word(body, 0), feeRecipientWord, "guardian");
  assert.equal(BigInt("0x" + word(body, 1)), 1_000_300n, "deadline");

  const newX = new Uint8Array(32).fill(0xaa);
  const newY = new Uint8Array(32).fill(0xbb);
  const initiate = adapter.buildInitiateRecoveryData({ newX, newY });
  assert.equal(initiate.slice(0, 10), "0x" + sel("initiateRecovery(bytes32,bytes32)"));
  body = bodyOf(initiate);
  assert.equal(word(body, 0), "aa".repeat(32));
  assert.equal(word(body, 1), "bb".repeat(32));

  const cancel = adapter.buildCancelRecoveryData({ deadline: 1_000_300n, ...assertion });
  assert.equal(cancel.slice(0, 10), "0x" + sel("cancelRecovery(uint64,bytes,bytes,bytes32,bytes32)"));
  body = bodyOf(cancel);
  assert.equal(BigInt("0x" + word(body, 0)), 1_000_300n, "deadline");

  assert.equal(adapter.buildFinalizeRecoveryData(), "0x" + sel("finalizeRecovery()"));
});
