// Read-only simulateTransaction helper: success/revert/timeout with mocked RPC.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Keypair,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { simulateTransaction } from "../dist/esm/index.js";

const BLOCKHASH = "11111111111111111111111111111111";
const OWNER = Keypair.generate();
const RECIPIENT = Keypair.generate().publicKey;

function legacyTx() {
  const tx = new Transaction({ feePayer: OWNER.publicKey, recentBlockhash: BLOCKHASH });
  tx.add(SystemProgram.transfer({ fromPubkey: OWNER.publicKey, toPubkey: RECIPIENT, lamports: 1000 }));
  return tx;
}

function v0Tx() {
  const message = new TransactionMessage({
    payerKey: OWNER.publicKey,
    recentBlockhash: BLOCKHASH,
    instructions: [SystemProgram.transfer({ fromPubkey: OWNER.publicKey, toPubkey: RECIPIENT, lamports: 1000 })],
  }).compileToV0Message();
  return new VersionedTransaction(message);
}

function rpcOk(value) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ jsonrpc: "2.0", id: 1, result: { value } }),
  };
}

function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = original;
    });
}

test("simulates a legacy transaction and sends base64 wire bytes", async () => {
  const requests = [];
  await withFetch(
    async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body), signal: init.signal });
      return rpcOk({ err: null, logs: ["ok"], unitsConsumed: 150 });
    },
    async () => {
      const result = await simulateTransaction(legacyTx(), "https://solana-rpc.test");
      assert.deepEqual(result, { ok: true });
    },
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://solana-rpc.test");
  assert.equal(requests[0].body.method, "simulateTransaction");
  assert.equal(requests[0].body.params[1].encoding, "base64");
  assert.equal(requests[0].body.params[1].sigVerify, false);
  const bytes = Buffer.from(requests[0].body.params[0], "base64");
  assert.ok(bytes.length > 0);
});

test("simulates a versioned (v0) transaction", async () => {
  let seen = null;
  await withFetch(
    async (_url, init) => {
      seen = JSON.parse(init.body);
      return rpcOk({ err: null });
    },
    async () => {
      assert.deepEqual(await simulateTransaction(v0Tx(), ["https://solana-rpc.test"]), { ok: true });
    },
  );
  assert.equal(seen.method, "simulateTransaction");
  assert.ok(Buffer.from(seen.params[0], "base64").length > 0);
});

test("reports a reverted instruction as a readable failure", async () => {
  const result = await withFetch(
    async () => rpcOk({ err: { InstructionError: [0, { Custom: 1 }] }, logs: ["Program failed"] }),
    () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /fail on-chain/i);
  assert.match(result.error, /nothing was signed or sent/i);
});

test("reports insufficient funds specifically", async () => {
  const result = await withFetch(
    async () => rpcOk({ err: { InstructionError: [0, "InsufficientFunds"] } }),
    () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /enough SOL/i);
});

test("bounds a hanging RPC with a timeout and never reports success", async () => {
  const hanging = (_url, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      const abort = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort);
    });
  const started = Date.now();
  const result = await withFetch(hanging, () =>
    simulateTransaction(legacyTx(), "https://solana-rpc.test", 25),
  );
  assert.ok(Date.now() - started < 1000);
  assert.equal(result.ok, false);
  assert.match(result.error, /didn't respond in time/i);
});

test("fails closed on an invalid transaction, HTTP error and malformed response", async () => {
  const invalid = await simulateTransaction({ nope: true }, "https://solana-rpc.test");
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /couldn't be serialized/i);

  const httpError = await withFetch(
    async () => ({ ok: false, status: 503, json: async () => ({}) }),
    () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
  );
  assert.equal(httpError.ok, false);
  assert.match(httpError.error, /HTTP 503/);

  const malformed = await withFetch(
    async () => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", result: {} }) }),
    () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
  );
  assert.equal(malformed.ok, false);
  assert.match(malformed.error, /invalid simulation response/i);
});

test("fails closed when simulateTransaction result.value lacks an explicit null err", async () => {
  for (const value of [{}, [], { err: false }, null, "ok"]) {
    const result = await withFetch(
      async () => rpcOk(value),
      () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
    );
    assert.equal(result.ok, false, `value ${JSON.stringify(value)} must not succeed`);
    assert.match(result.error, /nothing was signed or sent/i);
  }
  const emptyErr = await withFetch(
    async () => rpcOk({}),
    () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
  );
  assert.equal(emptyErr.ok, false);
  assert.match(emptyErr.error, /invalid simulation response/i);
  const falseErr = await withFetch(
    async () => rpcOk({ err: false }),
    () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
  );
  assert.equal(falseErr.ok, false);
  assert.match(falseErr.error, /fail on-chain/i);
  const arrayValue = await withFetch(
    async () => rpcOk([]),
    () => simulateTransaction(legacyTx(), "https://solana-rpc.test"),
  );
  assert.equal(arrayValue.ok, false);
  assert.match(arrayValue.error, /invalid simulation response/i);
});

test("fails over to the next RPC endpoint on transport errors", async () => {
  const urls = [];
  const result = await withFetch(
    async (url) => {
      urls.push(url);
      if (urls.length === 1) throw new TypeError("fetch failed");
      return rpcOk({ err: null });
    },
    () => simulateTransaction(legacyTx(), ["https://rpc-a.test", "https://rpc-b.test"]),
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(urls, ["https://rpc-a.test", "https://rpc-b.test"]);
});
