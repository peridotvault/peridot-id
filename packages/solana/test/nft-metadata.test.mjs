// NFT metadata reading: classic Metaplex account layout + getNftsOf fallbacks.
// Run: pnpm --filter @peridotvault/pid-solana test
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { getNftsOf, parseMetadataName, parseMetadataUri } from "../dist/esm/index.js";

const MINT = new PublicKey("So11111111111111111111111111111111111111112");
// Metaplex stores fixed-capacity strings: u32 length (= max) + UTF-8 padded.
function padded(value, max) {
  const buf = Buffer.alloc(4 + max);
  buf.writeUInt32LE(max, 0);
  buf.write(value, 4, "utf8");
  return buf;
}
function metadataAccount(name, symbol, uri) {
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.alloc(32),
    Buffer.alloc(32),
    padded(name, 32),
    padded(symbol, 10),
    padded(uri, 200),
  ]);
}
function ownerBalance(mint, amount = "1", decimals = 0) {
  return { mint: mint.toBase58(), amount, decimals, account: "ata" };
}

test("parses the on-chain name and uri from a Metaplex metadata account", () => {
  const data = metadataAccount("Yugi Bao", "NEFTRAFF", "https://shdw.example/1.json");
  assert.equal(parseMetadataName(data), "Yugi Bao");
  assert.equal(parseMetadataUri(data), "https://shdw.example/1.json");
});

test("getNftsOf reads metadata, dedupes candidates and falls back on-chain", async () => {
  const mint2 = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  const data1 = metadataAccount("Onchain One", "ONE", "https://meta.example/1.json");
  const data2 = metadataAccount("Onchain Two", "TWO", "https://meta.example/2.json");
  const META = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
  const pdaOf = (mint) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("metadata"), META.toBuffer(), mint.toBuffer()],
      META,
    )[0].toBase58();
  const dataByPda = new Map([[pdaOf(MINT), data1], [pdaOf(mint2), data2]]);
  const rpc = {
    getTokenAccountsByOwner: async () => [
      ownerBalance(MINT),
      ownerBalance(MINT), // same mint twice: one row
      ownerBalance(mint2),
      ownerBalance(mint2, "5"), // fungible: not an NFT
    ],
    getAccountInfo: async (pub) => ({ data: dataByPda.get(pub.toBase58()) ?? null }),
  };
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/1.json")) {
      return new Response(JSON.stringify({ name: "Offchain One", image: "https://img.example/1.png" }), { status: 200 });
    }
    return new Response("nope", { status: 404 });
  };
  try {
    const nfts = await getNftsOf(rpc, new PublicKey("11111111111111111111111111111111"));
    assert.deepEqual(nfts, [
      { mint: MINT.toBase58(), uri: "https://meta.example/1.json", name: "Offchain One", image: "https://img.example/1.png" },
      { mint: mint2.toBase58(), uri: "https://meta.example/2.json", name: "Onchain Two" },
    ]);
  } finally {
    globalThis.fetch = saved;
  }
});

test("getNftsOf never fetches a private or non-https metadata uri", async () => {
  const data = metadataAccount("Private", "PRIV", "http://169.254.169.254/latest/meta-data");
  const rpc = {
    getTokenAccountsByOwner: async () => [ownerBalance(MINT)],
    getAccountInfo: async () => ({ data }),
  };
  let fetched = false;
  const saved = globalThis.fetch;
  globalThis.fetch = async () => {
    fetched = true;
    return new Response("{}", { status: 200 });
  };
  try {
    const nfts = await getNftsOf(rpc, new PublicKey("11111111111111111111111111111111"));
    assert.equal(fetched, false);
    assert.equal(nfts[0].name, "Private");
    assert.equal(nfts[0].image, undefined);
  } finally {
    globalThis.fetch = saved;
  }
});
