// resolveTokenDepositTarget: explicit, fail-closed SPL deposit target resolution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getAssociatedTokenAddress, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { SolanaAdapter } from "../dist/esm/index.js";
import { PublicKey } from "@solana/web3.js";

const MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const OTHER_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const DEPOSIT = new PublicKey("11111111111111111111111111111112");
const OTHER = new PublicKey("11111111111111111111111111111113");

// Classic SPL Token Account: mint(0..32) owner(32..64) ... state at offset 108
// (0 = uninitialized, 1 = initialized, 2 = frozen).
function tokenAccountData(mint, owner, state = 1, size = 165) {
  const data = Buffer.alloc(size);
  Buffer.from(mint.toBytes()).copy(data, 0);
  Buffer.from(owner.toBytes()).copy(data, 32);
  if (data.length > 108) data[108] = state;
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

import { buildExternalTransferWithConnection } from "../dist/esm/index.js";

const OWNER = new PublicKey("11111111111111111111111111111113");
const BLOCKHASH = "11111111111111111111111111111111";

function fakeConnection(accounts) {
  return {
    getLatestBlockhash: async () => ({ blockhash: BLOCKHASH }),
    getAccountInfo: async (pubkey) => accounts.get(pubkey.toBase58()) ?? null,
  };
}

test("external SPL agent funding sends directly to the verified token account with no ATA creation", async () => {
  // Deposit address IS existing token account for the mint.
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER) }]]);
  const { transaction } = await buildExternalTransferWithConnection(fakeConnection(accounts), {
    from: OWNER.toBase58(),
    to: DEPOSIT.toBase58(),
    amount: 123n,
    mint: MINT.toBase58(),
    depositAddress: DEPOSIT.toBase58(),
  });
  const ix = transaction.instructions;
  assert.equal(ix.length, 1, "no account-creation instruction");
  assert.equal(ix[0].programId.toBase58(), TOKEN_PROGRAM_ID.toBase58());
  assert.equal(ix[0].keys[1].pubkey.toBase58(), DEPOSIT.toBase58(), "destination is the verified token account");
});

test("external SPL agent funding resolves a wallet deposit address to its existing canonical ATA", async () => {
  const ata = await getAssociatedTokenAddress(MINT, DEPOSIT, true);
  const accounts = new Map([
    [DEPOSIT.toBase58(), { owner: new PublicKey("11111111111111111111111111111111"), data: Buffer.alloc(0) }],
    [ata.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, DEPOSIT) }],
  ]);
  const { transaction } = await buildExternalTransferWithConnection(fakeConnection(accounts), {
    from: OWNER.toBase58(),
    to: DEPOSIT.toBase58(),
    amount: 9n,
    mint: MINT.toBase58(),
    depositAddress: DEPOSIT.toBase58(),
  });
  const ix = transaction.instructions;
  assert.equal(ix.length, 1, "no account-creation instruction");
  assert.equal(ix[0].keys[1].pubkey.toBase58(), ata.toBase58());
});

test("external SPL agent funding fails closed when the deposit target is unverified", async () => {
  await assert.rejects(
    () =>
      buildExternalTransferWithConnection(fakeConnection(new Map()), {
        from: OWNER.toBase58(),
        to: DEPOSIT.toBase58(),
        amount: 1n,
        mint: MINT.toBase58(),
        depositAddress: DEPOSIT.toBase58(),
      }),
    (err) => err.code === "deposit_target_unresolved",
  );
});

test("external SPL agent funding fails closed for a token account of another mint", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(OTHER_MINT, DEPOSIT) }]]);
  await assert.rejects(
    () =>
      buildExternalTransferWithConnection(fakeConnection(accounts), {
        from: OWNER.toBase58(),
        to: DEPOSIT.toBase58(),
        amount: 1n,
        mint: MINT.toBase58(),
        depositAddress: DEPOSIT.toBase58(),
      }),
    (err) => err.code === "deposit_target_unresolved",
  );
});

// ---- M1 completeness: reject every unsupported/invalid token-account state ----

test("accepts a valid initialized, unfrozen classic token account", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 1) }]]);
  const resolved = await adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT);
  assert.equal(resolved.kind, "token_account");
  assert.equal(resolved.tokenAccount.toBase58(), DEPOSIT.toBase58());
});

test("rejects a frozen classic token account", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 2) }]]);
  await assert.rejects(
    () => adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT),
    (err) => err.code === "deposit_target_unresolved" && /frozen/i.test(err.message),
  );
});

test("rejects an uninitialized classic token account", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 0) }]]);
  await assert.rejects(
    () => adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT),
    (err) => err.code === "deposit_target_unresolved" && /uninitialized/i.test(err.message),
  );
});

test("rejects a truncated / wrong-size token account", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 1, 72) }]]);
  await assert.rejects(
    () => adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT),
    (err) => err.code === "deposit_target_unresolved" && /unexpected size/i.test(err.message),
  );
  const padded = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 1, 170) }]]);
  await assert.rejects(
    () => adapterWith(padded).resolveTokenDepositTarget(MINT, DEPOSIT),
    (err) => err.code === "deposit_target_unresolved" && /unexpected size/i.test(err.message),
  );
});

test("rejects a Token-2022 deposit target explicitly (unsupported program)", async () => {
  const accounts = new Map([[DEPOSIT.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 1) }]]);
  await assert.rejects(
    () => adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT),
    (err) => err.code === "deposit_target_unresolved" && /Token-2022/i.test(err.message),
  );
});

test("rejects frozen/uninitialized/Token-2022 canonical ATAs when resolving a wallet deposit address", async () => {
  const ata = await getAssociatedTokenAddress(MINT, DEPOSIT, true);
  for (const [owner, state, pattern] of [
    [TOKEN_PROGRAM_ID, 2, /frozen/i],
    [TOKEN_PROGRAM_ID, 0, /uninitialized/i],
    [TOKEN_2022_PROGRAM_ID, 1, /Token-2022/i],
  ]) {
    const accounts = new Map([
      [DEPOSIT.toBase58(), { owner: new PublicKey("11111111111111111111111111111111"), data: Buffer.alloc(0) }],
      [ata.toBase58(), { owner, data: tokenAccountData(MINT, DEPOSIT, state) }],
    ]);
    await assert.rejects(
      () => adapterWith(accounts).resolveTokenDepositTarget(MINT, DEPOSIT),
      (err) => err.code === "deposit_target_unresolved" && pattern.test(err.message),
    );
  }
});

test("external SPL agent funding rejects frozen, uninitialized, truncated and Token-2022 deposit targets", async () => {
  const cases = [
    { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 2) },
    { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 0) },
    { owner: TOKEN_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 1, 71) },
    { owner: TOKEN_2022_PROGRAM_ID, data: tokenAccountData(MINT, OTHER, 1) },
  ];
  for (const account of cases) {
    const accounts = new Map([[DEPOSIT.toBase58(), account]]);
    await assert.rejects(
      () =>
        buildExternalTransferWithConnection(fakeConnection(accounts), {
          from: OWNER.toBase58(),
          to: DEPOSIT.toBase58(),
          amount: 5n,
          mint: MINT.toBase58(),
          depositAddress: DEPOSIT.toBase58(),
        }),
      (err) => err.code === "deposit_target_unresolved",
    );
  }
});
