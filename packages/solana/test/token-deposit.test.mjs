// resolveTokenDepositTarget: explicit, fail-closed SPL deposit target resolution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getAssociatedTokenAddress, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { SolanaAdapter } from "../dist/esm/index.js";
import { PublicKey } from "@solana/web3.js";

const MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const OTHER_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const DEPOSIT = new PublicKey("11111111111111111111111111111112");
const OTHER = new PublicKey("11111111111111111111111111111113");

function tokenAccountData(mint, owner) {
  const data = Buffer.alloc(165);
  Buffer.from(mint.toBytes()).copy(data, 0);
  Buffer.from(owner.toBytes()).copy(data, 32);
  return data;
}

function adapterWith(accounts) {
  const rpc = {
    getAccountInfo: async (pubkey) => accounts.get(pubkey.toBase58()) ?? null,
  };
  return new SolanaAdapter(rpc, new PublicKey(Buffer.alloc(32, 7)));
}

test("uses the deposit address directly when it is an initialized token account for the mint", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER) }]]);
  const resolved = await adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT);
  assert.equal(resolved.kind, "token_account");
  assert.equal(resolved.tokenAccount.toBase58(), DEPOSIT.toBase58());
});

test("resolves a wallet deposit address to its existing canonical ATA for the mint", async () => {
  const ata = await getAssociatedTokenAddress(MINT, DEPOSIT, true);
  const accounts = new Map([
    [DEPOSIT.toBase58(), { owner: new PublicKey("11111111111111111111111111111111"), data: Buffer.alloc(0) }],
    [ata.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, DEPOSIT) }],
  ]);
  const resolved = await adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT);
  assert.equal(resolved.kind, "wallet_ata");
  assert.equal(resolved.tokenAccount.toBase58(), ata.toBase58());
});

test("fails closed when no verified token account exists (never creates or guesses one)", async () => {
  const accounts = new Map();
  await assert.rejects(
    () => adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT),
    (err) => err.code === "deposit_target_unresolved",
  );
});

test("fails closed when the deposit address is a token account for a different mint", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(OTHER_MINT, DEPOSIT) }]]);
  await assert.rejects(
    () => adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT),
    (err) => err.code === "deposit_target_unresolved" && /different mint/.test(err.message),
  );
});
