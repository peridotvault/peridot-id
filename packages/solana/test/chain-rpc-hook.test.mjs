// N10: ChainRpc compatibility — a supplied beforeSend preparation hook must
// never be skipped by the sendTransaction fallback (fail closed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { SolanaAdapter } from "../dist/esm/index.js";

function adapterWith(rpc) {
  return new SolanaAdapter(rpc, new PublicKey(Buffer.alloc(32, 7)));
}

test("refuses to send when a beforeSend hook is supplied but ChainRpc lacks sendRawTransaction", async () => {
  let fallbackCalls = 0;
  const rpc = {
    sendTransaction: async () => {
      fallbackCalls += 1;
      return "sig-fallback";
    },
  };
  const events = [];
  await assert.rejects(
    () =>
      adapterWith(rpc).send(new Transaction(), [Keypair.generate()], {
        beforeSend: async () => {
          events.push("beforeSend");
        },
      }),
    /raw transaction send unavailable/,
  );
  assert.equal(fallbackCalls, 0);
  assert.deepEqual(events, []);
});

test("still uses sendTransaction fallback when no preparation hook is supplied", async () => {
  let fallbackCalls = 0;
  const rpc = {
    sendTransaction: async () => {
      fallbackCalls += 1;
      return "sig-fallback";
    },
  };
  const sig = await adapterWith(rpc).send(new Transaction(), []);
  assert.equal(sig, "sig-fallback");
  assert.equal(fallbackCalls, 1);
});

test("persists the signed envelope before the raw send when ChainRpc supports raw send", async () => {
  const events = [];
  const rawSeen = [];
  const rpc = {
    sendRawTransaction: async (raw) => {
      events.push("sendRaw");
      rawSeen.push(raw);
      return "sig-ok";
    },
    sendTransaction: async () => {
      events.push("sendTransaction");
      return "sig-wrong";
    },
  };
  const relayer = Keypair.generate();
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: "11111111111111111111111111111111" });
  let prepared;
  const sig = await adapterWith(rpc).send(tx, [relayer], {
    beforeSend: async (p) => {
      events.push("beforeSend");
      prepared = p;
    },
  });
  assert.equal(sig, "sig-ok");
  assert.deepEqual(events, ["beforeSend", "sendRaw"]);
  assert.ok(prepared.signature.length > 0);
  assert.equal(rawSeen[0], prepared.raw);
});
