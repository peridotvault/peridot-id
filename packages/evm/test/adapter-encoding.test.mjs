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
