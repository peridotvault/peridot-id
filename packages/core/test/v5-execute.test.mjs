// WP1: V5 execute signed fee-cap vectors (program <-> SDK byte parity).
// Runs against the BUILT package: `node --test test/*.test.mjs` from packages/core.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildExecutePayloadV5, DOMAIN_V5, OP_V5, sha256Sync, u16le, u64le, i64le } from "../dist/index.js";

const program = Buffer.alloc(32, 0x77);
const cluster = Buffer.alloc(32, 0x5a);
const accountId = Buffer.alloc(32, 0x22);
const callHash = Buffer.alloc(32, 0xcc);

describe("V5 execute payload fee cap (WP1)", () => {
  it("binds max_total_fee after policy_version, matching execute_v5.rs", async () => {
    const payload = await buildExecutePayloadV5(program, cluster, accountId, 7n, 1_700_000_000, 1, 150_000n, callHash);
    const ref = sha256Sync(Buffer.concat([
      DOMAIN_V5, Buffer.from([OP_V5.execute]), program, cluster, accountId,
      u64le(7n), i64le(1_700_000_000), u16le(1), u64le(150_000n), callHash,
    ]));
    assert.deepEqual(Buffer.from(payload), Buffer.from(ref));
  });

  it("changes the payload when max_total_fee changes", async () => {
    const a = await buildExecutePayloadV5(program, cluster, accountId, 7n, 1_700_000_000, 1, 150_000n, callHash);
    const b = await buildExecutePayloadV5(program, cluster, accountId, 7n, 1_700_000_000, 1, 150_001n, callHash);
    assert.notDeepEqual(Buffer.from(a), Buffer.from(b));
  });
});
