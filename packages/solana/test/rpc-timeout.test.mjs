// H3: Solana JSON-RPC calls are bounded by a hard timeout even when the
// server never answers (fetch hangs until the AbortSignal fires).
import { test } from "node:test";
import assert from "node:assert/strict";
import { rpcFetch, SolanaRpc } from "../dist/esm/index.js";

function hangingFetch() {
  return (_url, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      const abort = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort);
    });
}

test("rpcFetch aborts a hanging fetch", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = hangingFetch();
  try {
    const started = Date.now();
    await assert.rejects(() => rpcFetch(25)("https://rpc.test", { method: "POST" }));
    assert.ok(Date.now() - started < 1000);
  } finally {
    globalThis.fetch = original;
  }
});

test("SolanaRpc bounds a hanging Connection call through its fetch option", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (...args) => {
    calls += 1;
    return hangingFetch()(...args);
  };
  try {
    const rpc = new SolanaRpc("https://solana-rpc.test", "confirmed", 25);
    const started = Date.now();
    await assert.rejects(() => rpc.getLatestBlockhash());
    assert.ok(Date.now() - started < 1000);
    assert.ok(calls > 0);
  } finally {
    globalThis.fetch = original;
  }
});
