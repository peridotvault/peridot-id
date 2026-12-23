// PeridotID smart-account program — V4 integration suite (ANT-612 permissionless,
// ANT-863 B2 V3 hard close).
//
// Runs against a local `solana-test-validator`. Covers the V4 authorization + fee
// split (`max_total_fee`-capped discs 11-14), domain separation, replay/expiry/TTL,
// rotation, close, token + generic-CPI execution, the ANT-635 revenue vault,
// and the ANT-863 B2 V3 hard-close pins (discs 1/2/5/6 → V3Deprecated 0x25,
// over-cap → FeeExceedsMax 0xc). Keep-alive discs 0 (dead), 3 + 4 (live) covered.
// Domain-free since ANT-197: no RP-ID hash is stored or verified on-chain.
//
// Creation is permissionless (ANT-610 spec §5, ANT-612): ANY signer may submit
// `activate`/`activateV4` — a signature proves possession of the supplied key.
// ANT-866 B1 binds the claim to the key: the PDA commits to
// `sha256(authority)`, so counterfactual funding at a bound address is
// unclaimable by non-owners (a different key derives a different address).
// Every claim still splits relayerFee → submitter + protocolFee → the
// program-bound `[b"treasury"]` PDA vault (ANT-635). No treasury keypair, no
// allowlist, no build-time recipient. Direct `initialize` (disc 0) is dead in
// all builds (`InitializeDeprecated`); immediate `close` (disc 4) is dead in
// all builds (`CloseDeprecated`) — teardown routes through the grace flow
// (`close_request`/`close_cancel`/`close_finalize`, disc 33-35) with a
// permanent tombstone (see tests/b1-close.mjs).
//
//
// Usage:
//   export PATH="$HOME/.local/share/solana/install/releases/2.3.13/solana-release/bin:$PATH"
//   cd contracts/svm/smart-account
//   cargo build-sbf   (no PID_BACKEND / PID_TREASURY since ANT-661: PDA vault)
//   solana-test-validator --reset > /tmp/validator.log 2>&1 &
//   solana program deploy ../target/deploy/peridot_smart_account.so \
//     --program-id ../target/deploy/peridot_smart_account-keypair.json
//   node tests/integration.mjs <program-id>   # ~67 cases incl. vault admin/withdraw + V3 hard-close pins (count printed at end)
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  sendAndConfirmTransaction, LAMPORTS_PER_SOL, TransactionInstruction,
} from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";

const PROGRAM = new PublicKey(process.argv[2] || "CiwLJ1hMNjSRdZj2yMVt9BseRTjVd4pjz7Mxr9yXf6NT");
const SECP = new PublicKey("Secp256r1SigVerify1111111111111111111111111");
const INSTRUCTIONS = new PublicKey("Sysvar1nstructions1111111111111111111111111");
const DOMAIN_V3 = Buffer.from("PID|SOLANA|SMART_ACCOUNT|v3");
const DOMAIN_V4 = Buffer.from("PID|SOLANA|SMART_ACCOUNT|v4");
const DOMAIN_V5 = Buffer.from("PID|SOLANA|SMART_ACCOUNT|v5");
const DOMAIN_V2 = Buffer.from("PID|SOLANA|SMART_ACCOUNT|v2");
// Local/devnet default build bakes an all-zero CLUSTER_ID (PID_CLUSTER_ID unset).
const CLUSTER_ID = Buffer.alloc(32);
const BPF_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
// Authenticator-data prefix for fixtures. The program never compares these
// bytes (ANT-197 domain-free); any 32-byte prefix verifies if key/message/
// challenge/UV pass. Neutral value — never a real RP hash.
const AUTH_PREFIX = crypto.createHash("sha256").update("test-rp").digest();
const N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");

const OP = { initialize: 0, withdrawSol: 1, withdrawToken: 2, updateAuthority: 3, close: 4, activate: 5, execute: 6 };
// V4 fee-capped siblings (ANT-863 B2: the only live fee paths).
const OP_V4 = { withdrawSol: 11, withdrawToken: 12, execute: 13, activate: 14 };
const OP_V5 = { updateAuthority: 20, execute: 21 };
// V3Deprecated custom error (PeridotError::V3Deprecated = 37 = 0x25).
const V3_DEPRECATED_HEX = "0x25";
// FeeExceedsMax custom error (PeridotError::FeeExceedsMax = 12 = 0xc).
const FEE_EXCEEDS_MAX_HEX = "0xc";
const POLICY_V1 = 1;
// Canonical V3 split (mirrors fee::split_attested_fee): relayerFee = networkFee,
// protocolFee = floor(networkFee * 5000 / 10000).
const protocolFeeOf = (net) => (BigInt(net) * 5000n) / 10_000n;

const conn = new Connection(process.env.PID_RPC_URL || "http://127.0.0.1:8899", "confirmed");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();
const b64url = (b) => Buffer.from(b).toString("base64url");
const pidToSeed32 = (pid) => sha256(Buffer.from(pid.trim().toLowerCase(), "utf8"));
// ANT-866 B1: vault PDAs commit to the claiming key (`sha256(authority)` seed);
// tombstones are pid-only (block re-claim by any key).
const keyHash = (authComp) => sha256(Buffer.from(authComp));
const vaultPda = (accountId32, authComp) => PublicKey.findProgramAddressSync(
  [Buffer.from("peridot_id"), Buffer.from("account"), accountId32, keyHash(authComp)], PROGRAM)[0];
const tombstonePda = (accountId32) => PublicKey.findProgramAddressSync(
  [Buffer.from("peridot_id"), Buffer.from("tombstone"), accountId32], PROGRAM)[0];

// Program-bound revenue vault PDAs (ANT-635): no treasury keypair exists.
// Protocol fees go to the `[b"treasury"]` PDA (derived per program id) on
// every claim; the `[b"config"]` PDA holds the admin set (init-once below).
const [TREASURY_PDA] = PublicKey.findProgramAddressSync([Buffer.from("treasury")], PROGRAM);
const [CONFIG_PDA] = PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM);
// WP4: InitTreasury is gated on the program's upgrade authority, which the
// local deploy sets to the CLI payer keypair (~/.config/solana/id.json) unless
// --keypair overrides it. Override with PID_UPGRADE_AUTHORITY_KEYPAIR.
const [PROGRAM_DATA_PDA] = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], BPF_LOADER);
function loadUpgradeAuthority() {
  const file = process.env.PID_UPGRADE_AUTHORITY_KEYPAIR || path.join(os.homedir(), ".config", "solana", "id.json");
  try {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
  } catch (e) {
    throw new Error(`need the program upgrade authority keypair (${file}): ${e.message}`);
  }
}
const upgradeAuthority = loadUpgradeAuthority();
// Volunteer submitter: a random payer with no special role, proving creation
// needs no allowlist (ANT-612 AC-S1: activation by >=2 distinct payers).
// Vault admin: the fee-capped InitTreasury authority (WP4), which is the
// upgrade authority that deployed the program.
const adminKp = upgradeAuthority;
const volunteer = Keypair.generate();

function lowS(sig) {
  const r = BigInt("0x" + sig.subarray(0, 32).toString("hex"));
  let s = BigInt("0x" + sig.subarray(32).toString("hex"));
  if (s > N / 2n) s = N - s;
  const buf = Buffer.alloc(64);
  Buffer.from(r.toString(16).padStart(64, "0"), "hex").copy(buf, 0);
  Buffer.from(s.toString(16).padStart(64, "0"), "hex").copy(buf, 32);
  return buf;
}

function compressedPub(pub) {
  const der = pub.export({ format: "der", type: "spki" });
  const raw = der.subarray(der.length - 65);
  const X = raw.subarray(1, 33);
  return Buffer.concat([Buffer.from([(raw[64] & 1) ? 0x03 : 0x02]), X]);
}

// V3 authenticatorData: 32-byte prefix ‖ UV flag ‖ counter. The program checks
// only the UV bit — the prefix is never compared (ANT-197 domain-free).
function authData(prefix = AUTH_PREFIX, flags = 0x05) {
  return Buffer.concat([prefix, Buffer.from([flags]), Buffer.from([0, 0, 0, 1])]);
}

function makeAssertion(payloadHash, { prefix, flags } = {}) {
  const clientDataJSON = Buffer.from(JSON.stringify({
    type: "webauthn.get", challenge: b64url(payloadHash), origin: "test.invalid",
  }));
  const ad = authData(prefix, flags);
  return { clientDataJSON, messageData: Buffer.concat([ad, sha256(clientDataJSON)]) };
}

// Sign an arbitrary V3 payload hash with a P-256 keypair ({ privateKey, publicKey }).
function signPayload(keypair, payloadHash, assertionOpts) {
  const a = makeAssertion(payloadHash, assertionOpts);
  const sig = lowS(crypto.sign("sha256", a.messageData, { key: keypair.privateKey, dsaEncoding: "ieee-p1363" }));
  return { ...a, sig, comp: compressedPub(keypair.publicKey) };
}

const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };

// ---- V3 payload builders (mirror contracts/WHITEPAPER.md §§2, 6) ----
// Retained ONLY for the hard-close regression cases (ANT-863 B2): well-formed
// V3 signatures must reject with V3Deprecated (0x25), never settle.
const initPayloadV3 = (accountId32, authorityComp) =>
  sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.initialize]), accountId32, authorityComp]));
const activatePayloadV3 = (accountId32, authorityComp, policy, expiry) =>
  sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.activate]), accountId32, authorityComp, u16(policy), i64(expiry)]));
const withdrawPayloadV3 = (accountId32, nonce, amount, destBytes, expiry, policy, sourceBytes = null) => {
  const op = sourceBytes ? OP.withdrawToken : OP.withdrawSol;
  const parts = [DOMAIN_V3, Buffer.from([op]), accountId32, u64(nonce), u64(amount), destBytes, i64(expiry), u16(policy)];
  if (sourceBytes) parts.push(sourceBytes);
  return sha256(Buffer.concat(parts));
};
// ---- V4 payload builders (ANT-544 B5, ANT-556): as V3 plus the user-approved
// max_total_fee bound, verified under DOMAIN_V4. Field order mirrors the
// on-chain `payload_hash_v4` call sites exactly. ----
const activatePayloadV4 = (accountId32, authorityComp, policy, maxTotalFee, expiry) =>
  sha256(Buffer.concat([DOMAIN_V4, Buffer.from([OP_V4.activate]), accountId32, authorityComp, u16(policy), u64(maxTotalFee), i64(expiry)]));
const withdrawPayloadV4 = (accountId32, nonce, amount, destBytes, expiry, policy, maxTotalFee, sourceBytes = null) => {
  const op = sourceBytes ? OP_V4.withdrawToken : OP_V4.withdrawSol;
  const parts = [DOMAIN_V4, Buffer.from([op]), accountId32, u64(nonce), u64(amount), destBytes, i64(expiry), u16(policy), u64(maxTotalFee)];
  if (sourceBytes) parts.push(sourceBytes);
  return sha256(Buffer.concat(parts));
};
const rotatePayloadV3 = (accountId32, nonce, newAuth, expiry) =>
  sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.updateAuthority]), accountId32, u64(nonce), newAuth, i64(expiry)]));
const closePayloadV3 = (accountId32, nonce, destBytes, expiry) =>
  sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.close]), accountId32, u64(nonce), destBytes, i64(expiry)]));
// disc=6 execute V3: op-tag ‖ account ‖ nonce ‖ expiry ‖ policy ‖ call_hash,
// where call_hash = sha256(target ‖ count ‖ metas(addr ‖ flags) ‖ data_len ‖ data).
// Retained ONLY for the hard-close regression case (must reject 0x25).
const FLAG_W = 1, FLAG_S = 2;
function execCall(target, metas, data) {
  return Buffer.concat([
    target, Buffer.from([metas.length]),
    ...metas.flatMap(([a, f]) => [a, Buffer.from([f])]),
    u16(data.length), data,
  ]);
}
const executePayloadV3 = (accountId32, nonce, expiry, policy, callHash) =>
  sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.execute]), accountId32, u64(nonce), i64(expiry), u16(policy), callHash]));
// disc=13 execute V4: op-tag ‖ account ‖ nonce ‖ expiry ‖ policy ‖ max_total_fee ‖ call_hash.
const executePayloadV4 = (accountId32, nonce, expiry, policy, maxTotalFee, callHash) =>
  sha256(Buffer.concat([DOMAIN_V4, Buffer.from([OP_V4.execute]), accountId32, u64(nonce), i64(expiry), u16(policy), u64(maxTotalFee), callHash]));
// disc=21 execute V5 (fee-capped V5 sibling): op ‖ program ‖ cluster ‖ account ‖ nonce ‖
// expiry ‖ policy ‖ max_total_fee ‖ call_hash.
const executePayloadV5 = (accountId32, nonce, expiry, policy, maxTotalFee, callHash) =>
  sha256(Buffer.concat([DOMAIN_V5, Buffer.from([OP_V5.execute]), PROGRAM.toBuffer(), CLUSTER_ID, accountId32, u64(nonce), i64(expiry), u16(policy), u64(maxTotalFee), callHash]));
// disc=13 layout: nonce|target|count|metas|data_len|data|expiry|policy|network_fee|max_total_fee|len|json.
// Remaining keys cover each non-PDA meta in order (the PDA maps to account 0).
function executeIx(pda, relayerPub, nonce, target, metas, data, policy, networkFee, maxTotalFee, expiry, keypair, accountId32, assertionOpts) {
  const call = execCall(target, metas, data);
  const s = signPayload(keypair, executePayloadV4(accountId32, nonce, expiry, policy, maxTotalFee, sha256(call)), assertionOpts);
  const metaBytes = Buffer.concat(metas.flatMap(([a, f]) => [a, Buffer.from([f])]));
  const programIx = new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: relayerPub, isSigner: true, isWritable: true },
      { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(target), isSigner: false, isWritable: false },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      ...metas.filter(([a]) => !a.equals(pda.toBuffer())).map(([a, f]) => ({
        pubkey: new PublicKey(a), isSigner: false, isWritable: (f & FLAG_W) !== 0,
      })),
    ],
    programId: PROGRAM,
    data: wdData(13, [u64(nonce), target, Buffer.from([metas.length]), metaBytes, u16(data.length), data, i64(expiry), u16(policy), u64(networkFee), u64(maxTotalFee)], s.clientDataJSON),
  });
  return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
}

function buildSecpIx(pubkeyComp, sigRaw, messageData) {
  const o = Buffer.alloc(14);
  o.writeUInt16LE(49, 0); o.writeUInt16LE(0xffff, 2);
  o.writeUInt16LE(16, 4); o.writeUInt16LE(0xffff, 6);
  o.writeUInt16LE(113, 8); o.writeUInt16LE(messageData.length, 10); o.writeUInt16LE(0xffff, 12);
  return new TransactionInstruction({
    keys: [], programId: SECP,
    data: Buffer.concat([Buffer.from([1, 0]), o, pubkeyComp, sigRaw, messageData]),
  });
}

function wdData(disc, fields, clientDataJSON) {
  const lenB = Buffer.alloc(2); lenB.writeUInt16LE(clientDataJSON.length);
  return Buffer.concat([Buffer.from([disc]), ...fields, lenB, clientDataJSON]);
}

// disc=11 withdraw_sol V4: nonce|amount|dest|expiry|policy|network_fee|max_total_fee|len|json
function withdrawIx(pda, destPub, relayerPub, nonce, amount, destBytes, policy, networkFee, maxTotalFee, expiry, keypair, accountId32, assertionOpts) {
  const s = signPayload(keypair, withdrawPayloadV4(accountId32, nonce, amount, destBytes, expiry, policy, maxTotalFee), assertionOpts);
  const programIx = new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: destPub, isSigner: false, isWritable: true },
      { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
      { pubkey: relayerPub, isSigner: true, isWritable: true },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: wdData(11, [u64(nonce), u64(amount), destBytes, i64(expiry), u16(policy), u64(networkFee), u64(maxTotalFee)], s.clientDataJSON),
  });
  return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
}

// disc=3 update_authority (no fee path — keep-alive, unchanged)
function updateAuthIx(pda, accountId32, nonce, newAuth, expiry, keypair, assertionOpts) {
  const s = signPayload(keypair, rotatePayloadV3(accountId32, nonce, newAuth, expiry), assertionOpts);
  const programIx = new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: wdData(3, [u64(nonce), newAuth, i64(expiry)], s.clientDataJSON),
  });
  return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
}

// disc=0 initialize V3: account_id|authority|len|json
function initTx(accountId32, authorityComp, payerPub, pda, keypair, assertionOpts) {
  const s = signPayload(keypair, initPayloadV3(accountId32, authorityComp), assertionOpts);
  const programIx = new TransactionInstruction({
    keys: [
      { pubkey: payerPub, isSigner: true, isWritable: true },
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([0]), accountId32, authorityComp, u16(s.clientDataJSON.length), s.clientDataJSON]),
  });
  return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
}

// disc=14 activate V4: account_id|authority|policy|expiry|network_fee|max_total_fee|len|json
function activateIx(accountId32, authorityComp, policy, expiry, networkFee, maxTotalFee, relayerPub, pda, keypair, assertionOpts) {
  const s = signPayload(keypair, activatePayloadV4(accountId32, authorityComp, policy, maxTotalFee, expiry), assertionOpts);
  const programIx = new TransactionInstruction({
    keys: [
      { pubkey: relayerPub, isSigner: true, isWritable: true },
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      { pubkey: tombstonePda(accountId32), isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([14]), accountId32, authorityComp, u16(policy), i64(expiry), u64(networkFee), u64(maxTotalFee), u16(s.clientDataJSON.length), s.clientDataJSON]),
  });
  return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
}

// disc=4 close V3: nonce|expiry|len|json
function closeIx(pda, accountId32, destPub, nonce, expiry, keypair, assertionOpts) {
  const s = signPayload(keypair, closePayloadV3(accountId32, nonce, destPub.toBuffer(), expiry), assertionOpts);
  const programIx = new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: destPub, isSigner: false, isWritable: true },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: wdData(4, [u64(nonce), i64(expiry)], s.clientDataJSON),
  });
  return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
}

let passed = 0;
let failed = 0;
const results = [];

async function expectOk(tx, signers, label) {
  try {
    await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed", skipPreflight: true });
    results.push(`PASS ${label}`); passed++;
  } catch (e) {
    const logs = await e.getLogs?.(conn).catch(() => null);
    const errLine = logs?.find(l => l.includes("failed:") || l.includes("custom program error"));
    console.error(`LOGS ${label}:`, logs ? logs.join(" | ") : "(no logs)");
    results.push(`FAIL ${label}: ${errLine || String(e.message).split("\n")[0]}`); failed++;
  }
}

async function expectErr(tx, signers, label) {
  try {
    await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed", skipPreflight: true });
    results.push(`FAIL ${label} (expected rejection, tx succeeded)`); failed++;
  } catch {
    results.push(`PASS ${label}`); passed++;
  }
}

// Rejection with an exact custom program error (hex, e.g. "0x25" = 37).
// Used for the hard-close pins: the tx must fail with precisely this code,
// never with a shape/expiry error that could be mistaken for a live path.
async function expectCustom(tx, signers, label, hexCode) {
  try {
    await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed", skipPreflight: true });
    results.push(`FAIL ${label} (expected rejection, tx succeeded)`); failed++;
  } catch (e) {
    // NOTE: SendTransactionError.getLogs() needs the connection — and the
    // failed tx may take a moment to index, so poll like session.mjs does.
    const needle = `custom program error: ${hexCode}`;
    let hit = false;
    let lastLogs = null;
    const sig = e.signature;
    if (sig) {
      for (let i = 0; i < 15 && !hit; i++) {
        const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
        const logs = t?.meta?.logMessages || [];
        if (logs.length) lastLogs = logs;
        if (logs.join(" ").includes(needle)) hit = true;
        else await new Promise((r) => setTimeout(r, 300));
      }
    }
    if (hit) {
      results.push(`PASS ${label}`); passed++;
    } else {
      console.error(`LOGS ${label}:`, lastLogs ? lastLogs.join(" | ") : "(no logs)");
      results.push(`FAIL ${label} (expected ${needle})`); failed++;
    }
  }
}

async function main() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const authorityComp = compressedPub(publicKey);
  const { privateKey: k2, publicKey: p2 } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });

  const rentPayer = Keypair.generate();
  const dest = Keypair.generate();
  const NETWORK_FEE = 100_000n;
  const PROTOCOL_FEE = protocolFeeOf(NETWORK_FEE); // 50000
  const TOTAL_FEE = NETWORK_FEE + PROTOCOL_FEE; // 150000
  await conn.confirmTransaction(await conn.requestAirdrop(rentPayer.publicKey, 10 * LAMPORTS_PER_SOL), "confirmed");
  await conn.confirmTransaction(await conn.requestAirdrop(dest.publicKey, 2 * LAMPORTS_PER_SOL), "confirmed");
  await conn.confirmTransaction(await conn.requestAirdrop(TREASURY_PDA, LAMPORTS_PER_SOL), "confirmed");
  await conn.confirmTransaction(await conn.requestAirdrop(volunteer.publicKey, 10 * LAMPORTS_PER_SOL), "confirmed");

  const chainNow = await conn.getBlockTime(await conn.getSlot());
  const exp = (delta = 300) => chainNow + delta;
  // Fresh chain clock (the snapshot above drifts as the suite runs — TTL-boundary
  // cases must measure against live time or they genuinely execute and burn nonces).
  const liveNow = async () => conn.getBlockTime(await conn.getSlot());
  const accountId32 = pidToSeed32("testmain@pid");
  const pda = vaultPda(accountId32, authorityComp);
  console.log(`program ${PROGRAM.toBase58()} pda ${pda.toBase58()}`);
  console.log(`treasury ${TREASURY_PDA.toBase58()} config ${CONFIG_PDA.toBase58()}`);

  // ---- ANT-635 revenue vault (disc 15-18): init + admin mgmt + withdraw ----
  if ((await conn.getBalance(adminKp.publicKey)) < LAMPORTS_PER_SOL) {
    await conn.confirmTransaction(await conn.requestAirdrop(adminKp.publicKey, 2 * LAMPORTS_PER_SOL), "confirmed");
  }
  // InitTreasury (15) accounts: [initer signer/writable, config PDA, treasury PDA,
  // system, program account (this id), ProgramData PDA] — WP4 authority gate.
  const initTreasuryIx = (initerPub, initialAdmin) => new TransactionInstruction({
    keys: [
      { pubkey: initerPub, isSigner: true, isWritable: true },
      { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
      { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: PROGRAM, isSigner: false, isWritable: false },
      { pubkey: PROGRAM_DATA_PDA, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([15]), initialAdmin]),
  });
  // ANT-801 (H3): delegated appoint (initer != initial_admin) is rejected
  // with Unauthorized — genesis appoints self only, before any state write.
  await expectErr(
    new Transaction().add(initTreasuryIx(rentPayer.publicKey, adminKp.publicKey.toBuffer())),
    [rentPayer],
    "delegated treasury appoint rejected (Unauthorized)",
  );
  // Idempotent across reruns on one ledger (first-writer-wins after the WP4
  // upgrade-authority gate).
  if (!(await conn.getAccountInfo(CONFIG_PDA))) {
    // WP4: a non-authority signer (even with H3 self-binding) is rejected
    // before any CPI/state write (Unauthorized = 0x2).
    await expectCustom(
      new Transaction().add(initTreasuryIx(rentPayer.publicKey, rentPayer.publicKey.toBuffer())),
      [rentPayer],
      "non-upgrade-authority init rejected (Unauthorized)",
      "0x2",
    );
    await expectOk(
      new Transaction().add(initTreasuryIx(adminKp.publicKey, adminKp.publicKey.toBuffer())),
      [adminKp],
      "init treasury creates config + vault PDAs",
    );
  } else {
    results.push("PASS init treasury creates config + vault PDAs (already initialized)"); passed++;
  }
  {
    const cfg = await conn.getAccountInfo(CONFIG_PDA);
    assert.ok(cfg, "config PDA exists");
    assert.equal(cfg.data.length, 264, "config len 264");
    assert.equal(cfg.data[0], 1, "config version = 1");
    assert.equal(cfg.data[1], 1, "admin_count = 1");
    assert.ok(Buffer.from(cfg.data.subarray(8, 40)).equals(adminKp.publicKey.toBuffer()), "admins[0] = initial admin");
    assert.equal(cfg.owner.toBase58(), PROGRAM.toBase58(), "config owned by program");
    const vault = await conn.getAccountInfo(TREASURY_PDA);
    assert.ok(vault, "treasury PDA exists");
    assert.equal(vault.owner.toBase58(), PROGRAM.toBase58(), "treasury owned by program");
    results.push("PASS treasury config layout v1"); passed++;
  }
  // Double-init fails (first-writer-wins, ConfigAlreadyInitialized).
  await expectErr(
    new Transaction().add(initTreasuryIx(adminKp.publicKey, adminKp.publicKey.toBuffer())),
    [adminKp],
    "double init rejected (ConfigAlreadyInitialized)",
  );
  // WithdrawRevenue (16): [treasury, config, admin signer, destination].
  const withdrawRevenueIx = (adminPub, destPub, amount) => new TransactionInstruction({
    keys: [
      { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
      { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
      { pubkey: adminPub, isSigner: true, isWritable: true },
      { pubkey: destPub, isSigner: false, isWritable: true },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([16]), u64(amount)]),
  });
  // Non-admin signer rejected (NotAdmin, no lamports move).
  {
    const stranger = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(stranger.publicKey, LAMPORTS_PER_SOL), "confirmed");
    const before = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    await expectErr(
      new Transaction().add(withdrawRevenueIx(stranger.publicKey, dest.publicKey, 1000n)),
      [stranger],
      "non-admin withdraw rejected (NotAdmin)",
    );
    assert.equal((await conn.getAccountInfo(TREASURY_PDA)).lamports, before, "vault untouched by non-admin");
  }
  // Overdraw incl. rent floor rejected (InsufficientFunds).
  {
    const bal = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    await expectErr(
      new Transaction().add(withdrawRevenueIx(adminKp.publicKey, dest.publicKey, BigInt(bal))),
      [adminKp],
      "overdraw (rent floor) rejected (InsufficientFunds)",
    );
  }
  // Destination = treasury PDA rejected (D2); destination owned by program rejected (D2).
  await expectErr(
    new Transaction().add(withdrawRevenueIx(adminKp.publicKey, TREASURY_PDA, 1000n)),
    [adminKp],
    "vault-as-destination rejected (D2)",
  );
  await expectErr(
    new Transaction().add(withdrawRevenueIx(adminKp.publicKey, pda, 1000n)),
    [adminKp],
    "program-owned destination rejected (D2)",
  );
  // Admin happy path: withdraw-all-but-rent is the max.
  {
    const rentFloor = await conn.getMinimumBalanceForRentExemption(0);
    const bal = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    const destBefore = (await conn.getAccountInfo(dest.publicKey)).lamports;
    const amount = BigInt(bal) - BigInt(rentFloor);
    assert.ok(amount > 0n, "vault holds more than the rent floor");
    await expectOk(
      new Transaction().add(withdrawRevenueIx(adminKp.publicKey, dest.publicKey, amount)),
      [adminKp],
      "admin withdraw revenue valid",
    );
    assert.equal((await conn.getAccountInfo(dest.publicKey)).lamports - destBefore, Number(amount), "destination credited");
    assert.equal((await conn.getAccountInfo(TREASURY_PDA)).lamports, rentFloor, "rent floor preserved");
    results.push("PASS revenue withdraw state + rent floor"); passed++;
    // Re-fund the vault so later fee-accrual assertions stay positive.
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: TREASURY_PDA, lamports: Number(amount) })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
  }
  // AddAdmin (17) / RemoveAdmin (18): [config, admin signer].
  const addAdminIx = (adminPub, newAdmin) => new TransactionInstruction({
    keys: [
      { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
      { pubkey: adminPub, isSigner: true, isWritable: true },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([17]), newAdmin]),
  });
  const removeAdminIx = (adminPub, target) => new TransactionInstruction({
    keys: [
      { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
      { pubkey: adminPub, isSigner: true, isWritable: true },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([18]), target]),
  });
  const secondAdmin = Keypair.generate();
  await expectOk(
    new Transaction().add(addAdminIx(adminKp.publicKey, secondAdmin.publicKey.toBuffer())),
    [adminKp],
    "add admin valid",
  );
  {
    const cfg = await conn.getAccountInfo(CONFIG_PDA);
    assert.equal(cfg.data[1], 2, "admin_count = 2");
    results.push("PASS admin added"); passed++;
  }
  // Non-admin cannot add.
  {
    const stranger = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(stranger.publicKey, LAMPORTS_PER_SOL), "confirmed");
    await expectErr(
      new Transaction().add(addAdminIx(stranger.publicKey, stranger.publicKey.toBuffer())),
      [stranger],
      "non-admin add rejected (NotAdmin)",
    );
  }
  await expectOk(
    new Transaction().add(removeAdminIx(adminKp.publicKey, secondAdmin.publicKey.toBuffer())),
    [adminKp],
    "remove admin valid",
  );
  {
    const cfg = await conn.getAccountInfo(CONFIG_PDA);
    assert.equal(cfg.data[1], 1, "admin_count back to 1");
    results.push("PASS admin removed"); passed++;
  }
  // Floor-1: removing the last admin fails (CannotRemoveLastAdmin).
  await expectErr(
    new Transaction().add(removeAdminIx(adminKp.publicKey, adminKp.publicKey.toBuffer())),
    [adminKp],
    "remove-last-admin rejected (CannotRemoveLastAdmin)",
  );


  // ---- direct initialize is dead in ALL builds (ANT-612, AC-S3) ----
  await expectErr(
    initTx(accountId32, authorityComp, rentPayer.publicKey, pda, { privateKey, publicKey }),
    [rentPayer],
    "direct initialize rejected for any payer (InitializeDeprecated)",
  );

  // ---- initialize: squat attempt (stranger claims victim id with own key) ----
  const squatId = pidToSeed32("testsquat@pid");
  const squatAuth = compressedPub(p2);
  const squatPda = vaultPda(squatId, squatAuth);
  await expectErr(
    initTx(squatId, squatAuth, rentPayer.publicKey, squatPda, { privateKey: k2, publicKey: p2 }),
    [rentPayer],
    "squat via initialize rejected (InitializeDeprecated)",
  );
  assert.equal(await conn.getAccountInfo(squatPda), null, "squat created nothing");

  // ---- permissionless activate, payer 1 (AC-S1): a random submitter claims ----
  // rentPayer holds no role: pre-fund covers rent + total, the claim splits
  // relayerFee to the submitter and protocolFee to TREASURY.
await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: pda, lamports: 150_000_000 })
  ), [rentPayer], { commitment: "confirmed" }), "confirmed");
  const beforePayer1 = (await conn.getAccountInfo(rentPayer.publicKey)).lamports;
  const beforeTreasury1 = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
await expectOk(
    activateIx(accountId32, authorityComp, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, pda, { privateKey, publicKey }),
    [rentPayer],
    "permissionless activate claims PDA (payer 1)",
  );
  assert.equal((await conn.getAccountInfo(TREASURY_PDA)).lamports - beforeTreasury1, Number(PROTOCOL_FEE), "payer-1 claim paid protocol fee to vault");
  assert.ok((await conn.getAccountInfo(rentPayer.publicKey)).lamports - beforePayer1 >= Number(NETWORK_FEE) - 50_000, "payer-1 received network reimbursement");
  results.push("PASS permissionless creation fee split (payer 1)"); passed++;

const acct = await conn.getAccountInfo(pda);
  assert.equal(acct.data.length, 112, "state len 112 (bound V3)");
  assert.equal(acct.data[0], 3, "version = 3");
  assert.equal(acct.data[1], 1, "authority_type = secp256r1");
  assert.equal(acct.data.readBigUInt64LE(4), 0n, "nonce = 0");
  assert.equal(Buffer.from(acct.data.subarray(12, 45)).equals(authorityComp), true, "authority stored");
  assert.equal(Buffer.from(acct.data.subarray(48, 80)).equals(accountId32), true, "account_id stored");
  assert.equal(Buffer.from(acct.data.subarray(80, 112)).equals(keyHash(authorityComp)), true, "claim-time key hash stored (B1 binding)");
  results.push("PASS domain-free state layout"); passed++;

  // ---- activate again → AlreadyInitialized (no replay, no double fee) ----
  await expectErr(
    activateIx(accountId32, authorityComp, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, pda, { privateKey, publicKey }),
    [rentPayer],
    "re-activate rejected (AlreadyInitialized)",
  );

  // ---- domain-free creation (ANT-197): a foreign-prefix assertion activates fine ----
  // The RP-ID pin is gone and so is the payer allowlist: only the user passkey
  // authorizes the claim. Volunteer payer (2nd distinct submitter, AC-S1).
  {
    const freeId = pidToSeed32("testfree@pid");
    const freePda = vaultPda(freeId, authorityComp);
await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: volunteer.publicKey, toPubkey: freePda, lamports: 150_000_000 })
    ), [volunteer], { commitment: "confirmed" }), "confirmed");
    await expectOk(
      activateIx(freeId, authorityComp, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, volunteer.publicKey, freePda, { privateKey, publicKey },
        { prefix: sha256("other-rp") }),
      [volunteer],
      "foreign-prefix assertion accepted (domain-free, payer 2)",
    );
    const freeAcct = await conn.getAccountInfo(freePda);
    assert.equal(freeAcct.data.length, 112, "foreign-prefix account is 112 bytes");
  }

  // ---- activate: permissionless claim + attested split, payer 3 (disc 5) ----
  // AC-S1: a third distinct submitter (volunteer, no role) relays the claim and
  // is reimbursed exactly; the vault still takes the protocol cut.
  {
    const actId = pidToSeed32("testactivate@pid");
    const actPda = vaultPda(actId, authorityComp);
    const funded = 150_000_000; // 0.15 SOL
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: actPda, lamports: funded })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");

    const beforeVol = (await conn.getAccountInfo(volunteer.publicKey)).lamports;
    const beforeTreasury = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    const actExpiry = exp();
    await expectOk(
      activateIx(actId, authorityComp, POLICY_V1, actExpiry, NETWORK_FEE, TOTAL_FEE, volunteer.publicKey, actPda, { privateKey, publicKey }),
      [volunteer],
      "volunteer-submitted activate claims PDA and splits relayer/protocol",
    );

    const claimed = await conn.getAccountInfo(actPda);
    assert.ok(claimed, "activate created on-chain account");
    assert.equal(claimed.data.length, 112, "activate wrote 112-byte bound state");
    assert.equal(claimed.owner.toBase58(), PROGRAM.toBase58(), "activate transferred ownership to program");
    assert.equal(claimed.lamports, funded - Number(TOTAL_FEE), "total fee reimbursed out of PDA");
    // Volunteer paid the tx fee (~5000) on top, so assert protocol exactly, relayer at-least.
    const afterTreasury = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    assert.equal(afterTreasury - beforeTreasury, Number(PROTOCOL_FEE), "vault received exactly the protocol fee");
    const afterVol = (await conn.getAccountInfo(volunteer.publicKey)).lamports;
    assert.ok(afterVol - beforeVol >= Number(NETWORK_FEE) - 50_000, "volunteer received network reimbursement");
    results.push("PASS activate state + fee split"); passed++;
  }

  // ---- activate with a wrong-key signature fails (anti-squat, AC-S2) ----
  // A signature from a different key cannot authorize the supplied authority.
  // This does not prevent a claimant from supplying their own authority.
  {
    const vicId = pidToSeed32("testvictim@pid");
    const vicPda = vaultPda(vicId, authorityComp);
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: vicPda, lamports: 150_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    const vicBefore = (await conn.getAccountInfo(vicPda)).lamports;
    await expectErr(
      activateIx(vicId, authorityComp, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, vicPda, { privateKey: k2, publicKey: p2 }),
      [rentPayer],
      "wrong-key activate rejected (Unauthorized)",
    );
    assert.equal((await conn.getAccountInfo(vicPda)).lamports, vicBefore, "victim deposit untouched by wrong-key claim");
    assert.equal((await conn.getAccountInfo(vicPda)).owner.toBase58(), SystemProgram.programId.toBase58(), "wrong-key claim created nothing");
  }

  // ---- ANT-866 B1 anti-squat proof: a claimant-selected key lands elsewhere ----
  // The pre-B1 characterization ("any key can activate any unclaimed PID at
  // its address") is CLOSED: the PDA commits to the claiming key, so an
  // attacker key derives a DIFFERENT address. Victim pre-funding at the bound
  // address is unclaimable by non-owners (counterfactual funding safety).
  {
    const boundVictimId = pidToSeed32("test-bound-victim@pid");
    const boundVictimPda = vaultPda(boundVictimId, authorityComp);
    const attackerPda = vaultPda(boundVictimId, squatAuth);
    assert.notEqual(attackerPda.toBase58(), boundVictimPda.toBase58(), "distinct keys derive distinct PDAs");
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: boundVictimPda, lamports: 150_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    const victimBefore = (await conn.getAccountInfo(boundVictimPda)).lamports;
    // Attacker self-signs a claim for the victim's pid with the ATTACKER key
    // (self-funded — the squatter pays their own claim, as in PoC-A).
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: attackerPda, lamports: 150_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    await expectOk(
      activateIx(boundVictimId, squatAuth, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, attackerPda, { privateKey: k2, publicKey: p2 }),

      [rentPayer],
      "attacker claim lands on the attacker's own bound PDA (permissionless, harmless)",
    );
    const attackerAcct = await conn.getAccountInfo(attackerPda);
    assert.ok(attackerAcct, "attacker claim created the attacker's account");
    assert.deepEqual(attackerAcct.data.subarray(12, 45), squatAuth, "attacker authority is stored on the attacker's account");
    // Victim pre-fund untouched: no code, full balance, still system-owned.
    const victimAfter = await conn.getAccountInfo(boundVictimPda);
    assert.equal(victimAfter.lamports, victimBefore, "victim pre-fund untouched by squat attempt");
    assert.equal(victimAfter.owner.toBase58(), SystemProgram.programId.toBase58(), "victim PDA unclaimed");
    results.push("PASS B1 counterfactual funding unclaimable by non-owners"); passed++;
  }

  // ---- activate an already-initialized account → rejected ----
  await expectErr(
    activateIx(accountId32, authorityComp, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, pda, { privateKey, publicKey }),
    [rentPayer],
    "activate on initialized account rejected",
  );

  // ---- activate with non-canonical vault account → InvalidDestination ----
  {
    const swapId = pidToSeed32("testswaptreasury@pid");
    const swapPda = vaultPda(swapId, authorityComp);
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: swapPda, lamports: 150_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    // No per-call treasury: tamper the account list instead.
    const s = signPayload({ privateKey, publicKey },
      activatePayloadV4(swapId, authorityComp, POLICY_V1, TOTAL_FEE, exp()));
    const evilTreasury = Keypair.generate();
    const swapIx = new TransactionInstruction({
      keys: [
        { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: swapPda, isSigner: false, isWritable: true },
        { pubkey: evilTreasury.publicKey, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
        { pubkey: tombstonePda(swapId), isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: Buffer.concat([Buffer.from([14]), swapId, authorityComp, u16(POLICY_V1), i64(exp()), u64(NETWORK_FEE), u64(TOTAL_FEE), u16(s.clientDataJSON.length), s.clientDataJSON]),
    });
    await expectErr(
      new Transaction().add(swapIx, buildSecpIx(s.comp, s.sig, s.messageData)),
      [rentPayer],
      "non-canonical vault rejected (InvalidDestination)",
    );
    assert.equal((await conn.getAccountInfo(swapPda)).owner.toBase58(), SystemProgram.programId.toBase58(), "swapped activate claimed nothing");
  }

  // ---- activate with unknown policy → UnknownFeePolicy ----
  {
    const polId = pidToSeed32("testpolicy@pid");
    const polPda = vaultPda(polId, authorityComp);
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: polPda, lamports: 150_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    await expectErr(
      activateIx(polId, authorityComp, 99, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, polPda, { privateKey, publicKey }),
      [rentPayer],
      "unknown policy rejected (UnknownFeePolicy)",
    );
  }

  // ---- deposit (plain transfer) ----
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: pda, lamports: 10_000_000 })
  ), [rentPayer], { commitment: "confirmed" });

  // ---- withdraw: valid (relayer-sponsored, attested split) ----
  const destBytes = dest.publicKey.toBuffer();
  const expiry = exp();
  const treasury0 = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
  const dest0 = (await conn.getAccountInfo(dest.publicKey)).lamports;
  // Save the valid nonce-0 assertion for the cross-account replay case below.
  // V4-signed: the sibling replay must still fail on account binding (InvalidChallenge),
  // proving the V3 hard close did not weaken cross-account isolation.
  const replayAssertion = signPayload({ privateKey, publicKey },
    withdrawPayloadV4(accountId32, 0, 5_000_000, destBytes, expiry, POLICY_V1, TOTAL_FEE));
  const replaySig = replayAssertion.sig;
  const replayComp = replayAssertion.comp;
  const replayClientData = replayAssertion.clientDataJSON;
  const replayMessage = replayAssertion.messageData;
  await expectOk(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 0, 5_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "withdraw valid",
  );
  assert.equal((await conn.getAccountInfo(dest.publicKey)).lamports - dest0, 5_000_000, "dest received amount");
  assert.equal((await conn.getAccountInfo(TREASURY_PDA)).lamports - treasury0, Number(PROTOCOL_FEE), "protocol fee to canonical vault");
  results.push("PASS attested fee split"); passed++;

  // ---- V4 cap enforced: attested total above max_total_fee reverts ----
  await expectCustom(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 1, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, NETWORK_FEE, expiry, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "over-cap V4 withdraw rejected (FeeExceedsMax)",
    FEE_EXCEEDS_MAX_HEX,
  );

  // ---- ANT-863 B2: V3 fee paths hard-closed (discs 1/2/5/6 -> V3Deprecated) ----
  // Well-formed V3 signatures with FRESH expiries: rejection proves the
  // on-chain gate, never expiry confusion. Nonces are irrelevant (the gate
  // fires before nonce validation) and no state moves.
  await expectCustom((() => {
    const s = signPayload({ privateKey, publicKey },
      withdrawPayloadV3(accountId32, 1, 1_000_000, destBytes, expiry, POLICY_V1));
    const programIx = new TransactionInstruction({
      keys: [
        { pubkey: pda, isSigner: false, isWritable: true },
        { pubkey: dest.publicKey, isSigner: false, isWritable: true },
        { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
        { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: wdData(1, [u64(1), u64(1_000_000), destBytes, i64(expiry), u16(POLICY_V1), u64(NETWORK_FEE)], s.clientDataJSON),
    });
    return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
  })(), [rentPayer], "V3 withdraw_sol rejected (V3Deprecated)", V3_DEPRECATED_HEX);
  {
    // V3 activate on an unclaimed PDA: no funding needed — the gate fires
    // before any balance or PDA validation.
    const depId = pidToSeed32("testv3deprecated@pid");
    const [depPda] = PublicKey.findProgramAddressSync([Buffer.from("peridot_id"), Buffer.from("account"), depId], PROGRAM);
    const s = signPayload({ privateKey, publicKey },
      activatePayloadV3(depId, authorityComp, POLICY_V1, expiry));
    await expectCustom(
      new Transaction().add(new TransactionInstruction({
        keys: [
          { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
          { pubkey: depPda, isSigner: false, isWritable: true },
          { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
        ],
        programId: PROGRAM,
        data: Buffer.concat([Buffer.from([5]), depId, authorityComp, u16(POLICY_V1), i64(expiry), u64(NETWORK_FEE), u16(s.clientDataJSON.length), s.clientDataJSON]),
      }), buildSecpIx(s.comp, s.sig, s.messageData)),
      [rentPayer],
      "V3 activate rejected (V3Deprecated)",
      V3_DEPRECATED_HEX,
    );
    assert.equal(await conn.getAccountInfo(depPda), null, "V3 activate created nothing");
  }
  // In-flight V3 with an EXPIRED signature: dead by the gate (which runs
  // before expiry validation) — and independently dead by the 600s TTL.
  await expectCustom((() => {
    const s = signPayload({ privateKey, publicKey },
      withdrawPayloadV3(accountId32, 1, 1_000_000, destBytes, chainNow - 60, POLICY_V1));
    const programIx = new TransactionInstruction({
      keys: [
        { pubkey: pda, isSigner: false, isWritable: true },
        { pubkey: dest.publicKey, isSigner: false, isWritable: true },
        { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
        { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: wdData(1, [u64(1), u64(1_000_000), destBytes, i64(chainNow - 60), u16(POLICY_V1), u64(NETWORK_FEE)], s.clientDataJSON),
    });
    return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
  })(), [rentPayer], "expired in-flight V3 rejected (V3Deprecated)", V3_DEPRECATED_HEX);

  // ---- unauthorized transfer (wrong passkey) ----
  await expectErr(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 1, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey: k2, publicKey: p2 }, accountId32),
    [rentPayer],
    "unauthorized passkey rejected",
  );

  // ---- invalid nonce / replay ----
  await expectErr(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 0, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "replay (nonce 0) rejected",
  );
  await expectErr(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 99, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "invalid nonce rejected",
  );

  // ---- expired expiry + over-TTL expiry ----
  await expectErr(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 1, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, chainNow - 60, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "expired expiry rejected",
  );
  await expectErr(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 1, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, (await liveNow()) + 660, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "over-TTL expiry rejected",
  );

  // ---- transaction substitution (challenge binds amount X, executes Y) ----
  await expectErr((() => {
    const s = signPayload({ privateKey, publicKey },
      withdrawPayloadV4(accountId32, 1, 1_000_000, destBytes, expiry, POLICY_V1, TOTAL_FEE));
    const programIx = new TransactionInstruction({
      keys: [
        { pubkey: pda, isSigner: false, isWritable: true },
        { pubkey: dest.publicKey, isSigner: false, isWritable: true },
        { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
        { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: wdData(11, [u64(1), u64(9_000_000), destBytes, i64(expiry), u16(POLICY_V1), u64(NETWORK_FEE), u64(TOTAL_FEE)], s.clientDataJSON),
    });
    return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
  })(), [rentPayer], "challenge/args mismatch rejected");

  // ---- V2-shaped payload must not verify as V4 (frozen domain separation) ----
  await expectErr((() => {
    const v2 = sha256(Buffer.concat([Buffer.from("PID|SOLANA|SMART_ACCOUNT|v2"),
      Buffer.from([OP.withdrawSol]), accountId32, u64(1), u64(1_000_000), destBytes, i64(expiry), u64(NETWORK_FEE), u16(POLICY_V1)]));
    const s = signPayload({ privateKey, publicKey }, v2);
    const programIx = new TransactionInstruction({
      keys: [
        { pubkey: pda, isSigner: false, isWritable: true },
        { pubkey: dest.publicKey, isSigner: false, isWritable: true },
        { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
        { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: wdData(11, [u64(1), u64(1_000_000), destBytes, i64(expiry), u16(POLICY_V1), u64(NETWORK_FEE), u64(TOTAL_FEE)], s.clientDataJSON),
    });
    return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
  })(), [rentPayer], "V2 payload rejected as V4");

  // ---- cross-account replay: A's nonce-0 assertion replayed on sibling B ----
  {
    const sibId = pidToSeed32("testsibling@pid");
    const sibPda = vaultPda(sibId, authorityComp);
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: sibPda, lamports: 150_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    await expectOk(
      activateIx(sibId, authorityComp, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, sibPda, { privateKey, publicKey }),
      [rentPayer],
      "sibling claimed via permissionless activate",
    );
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: sibPda, lamports: 10_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    // Same authority, same nonce (0), same everything — but the payload binds A's account_id.
    const replayIx = new TransactionInstruction({
      keys: [
        { pubkey: sibPda, isSigner: false, isWritable: true },
        { pubkey: dest.publicKey, isSigner: false, isWritable: true },
        { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
        { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: wdData(11, [u64(0), u64(5_000_000), destBytes, i64(expiry), u16(POLICY_V1), u64(NETWORK_FEE), u64(TOTAL_FEE)], replayClientData),
    });
    const sibBefore = (await conn.getAccountInfo(sibPda)).lamports;
    await expectErr(
      new Transaction().add(replayIx, buildSecpIx(replayComp, replaySig, replayMessage)),
      [rentPayer],
      "cross-account replay rejected (InvalidChallenge)",
    );
    assert.equal((await conn.getAccountInfo(sibPda)).lamports, sibBefore, "sibling untouched by replay");
    // Domain-free (ANT-197): a foreign-prefix assertion verifies on the sibling
    // (same key, nonce 0) — no RP comparison remains on-chain.
    await expectOk(
      withdrawIx(sibPda, dest.publicKey, rentPayer.publicKey, 0, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey, publicKey }, sibId, { prefix: sha256("other-rp") }),
      [rentPayer],
      "foreign-prefix assertion accepted (domain-free)",
    );
  }

  // ---- missing-UV assertion still rejected (UV is not domain pinning) ----
  await expectErr(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 1, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey, publicKey }, accountId32, { flags: 0x01 }),
    [rentPayer],
    "missing-UV assertion rejected (Unauthorized)",
  );

  // ---- account mismatch (wrong PDA in args vs actual) ----
  const otherId = pidToSeed32("testother@pid");
  const otherPda = vaultPda(otherId, authorityComp);
  await expectErr(
    withdrawIx(otherPda, dest.publicKey, rentPayer.publicKey, 1, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "account (PDA) mismatch rejected",
  );

  // ---- malformed instruction (truncated clientDataJSON length) ----
  const malformed = new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: dest.publicKey, isSigner: false, isWritable: true },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.from([11, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), // too short
  });
  await expectErr(new Transaction().add(malformed), [rentPayer], "malformed instruction rejected");

  // ---- authority rotation: valid + unauthorized ----
  const newAuth = compressedPub(p2);
  await expectOk(updateAuthIx(pda, accountId32, 1, newAuth, expiry, { privateKey, publicKey }), [rentPayer], "update_authority valid");

  // Zero-key rotation must be rejected even with a valid signature shape.
  await expectErr((() => {
    const s = signPayload({ privateKey: k2, publicKey: p2 },
      rotatePayloadV3(accountId32, 2, Buffer.alloc(33), expiry));
    const programIx = new TransactionInstruction({
      keys: [
        { pubkey: pda, isSigner: false, isWritable: true },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: wdData(3, [u64(2), Buffer.alloc(33), i64(expiry)], s.clientDataJSON),
    });
    return new Transaction().add(programIx, buildSecpIx(s.comp, s.sig, s.messageData));
  })(), [rentPayer], "zero-key rotation rejected");

  // Now the OLD key must be rejected, the NEW key accepted.
  await expectErr(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 2, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey, publicKey }, accountId32),
    [rentPayer],
    "old authority rejected after rotation",
  );
  await expectOk(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 2, 1_000_000, destBytes, POLICY_V1, NETWORK_FEE, TOTAL_FEE, expiry, { privateKey: k2, publicKey: p2 }, accountId32),
    [rentPayer],
    "new authority accepted after rotation",
  );

  // ---- rounding boundary: 1-lamport network fee → protocol 0, relayer made whole ----
  await expectOk(
    withdrawIx(pda, dest.publicKey, rentPayer.publicKey, 3, 1_000, destBytes, POLICY_V1, 1, 1, expiry, { privateKey: k2, publicKey: p2 }, accountId32),
    [rentPayer],
    "dust rounding withdraw valid",
  );

  // ---- close: immediate teardown is permanently disabled (ANT-866 B1) ----
  // Disc 4 still decodes, then rejects with CloseDeprecated — teardown must
  // route through the grace flow (close_request → cancel/finalize), covered
  // adversarially in tests/b1-close.mjs (squat + close-drain + re-claim).
  {
    const closeId = pidToSeed32("testclose@pid");
    const closePda = vaultPda(closeId, authorityComp);
    await conn.confirmTransaction(await sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: rentPayer.publicKey, toPubkey: closePda, lamports: 150_000_000 })
    ), [rentPayer], { commitment: "confirmed" }), "confirmed");
    await expectOk(
      activateIx(closeId, authorityComp, POLICY_V1, exp(), NETWORK_FEE, TOTAL_FEE, rentPayer.publicKey, closePda, { privateKey, publicKey }),
      [rentPayer],
      "close-test account claimed via permissionless activate",
    );
    await expectErr(
      closeIx(closePda, closeId, closePda, 0, exp(), { privateKey, publicKey }),
      [rentPayer],
      "immediate close rejected (CloseDeprecated)",
    );
    await expectErr(
      closeIx(closePda, closeId, dest.publicKey, 0, exp(), { privateKey, publicKey }),
      [rentPayer],
      "immediate close-to-destination rejected (CloseDeprecated)",
    );
    assert.ok(await conn.getAccountInfo(closePda), "deprecated close moved nothing");
  }

  // ---- sponsored token withdraw (disc 2) — tokens move via SPL CPI, attested split ----
  {
    const TOKEN_PROG = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const mintAuth = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(mintAuth.publicKey, LAMPORTS_PER_SOL), "confirmed");
    const mint = await createMint(conn, mintAuth, mintAuth.publicKey, null, 6);
    const smartToken = await getOrCreateAssociatedTokenAccount(conn, mintAuth, mint, pda, true);
    const destToken = await getOrCreateAssociatedTokenAccount(conn, mintAuth, mint, dest.publicKey);
    await mintTo(conn, mintAuth, mint, smartToken.address, mintAuth, 10_000_000);
    results.push("PASS token ATA + mint"); passed++;
    // nonce is 4 (withdraw 0, rotate 1, withdraw 2, dust withdraw 3; close used a throwaway).
    const ttNet = 100_000n;
    const ttMax = ttNet + protocolFeeOf(ttNet);
    const ttAmount = 2_000_000n;
    const tokenAtaBytes = destToken.address.toBuffer();
    const ttExpiry = exp();
    const ttPayload = withdrawPayloadV4(accountId32, 4, ttAmount, tokenAtaBytes, ttExpiry, POLICY_V1, ttMax, smartToken.address.toBuffer());
    const ttAssertion = makeAssertion(ttPayload);
    const ttSig = lowS(crypto.sign("sha256", ttAssertion.messageData, { key: k2, dsaEncoding: "ieee-p1363" }));
    const ttComp = compressedPub(p2);
    const tokenIx = new TransactionInstruction({
      keys: [
        { pubkey: pda, isSigner: false, isWritable: true },
        { pubkey: smartToken.address, isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: destToken.address, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROG, isSigner: false, isWritable: false },
        { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
        { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
        { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
      ],
      programId: PROGRAM,
      data: wdData(12, [u64(4), u64(ttAmount), tokenAtaBytes, i64(ttExpiry), u16(POLICY_V1), u64(ttNet), u64(ttMax)], ttAssertion.clientDataJSON),
    });
    const treasuryBefore = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    await expectOk(new Transaction().add(tokenIx, buildSecpIx(ttComp, ttSig, ttAssertion.messageData)), [rentPayer], "sponsored withdraw token valid");
    const smartBal = (await conn.getTokenAccountBalance(smartToken.address)).value.uiAmount;
    const destBal = (await conn.getTokenAccountBalance(destToken.address)).value.uiAmount;
    assert.equal(smartBal, 8, "smart ATA debited by token amount");
    assert.equal(destBal, 2, "dest ATA credited");
    const treasuryAfter = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    assert.equal(treasuryAfter - treasuryBefore, Number(protocolFeeOf(ttNet)), "token withdraw protocol fee exact");
    results.push("PASS token withdraw state + protocol fee"); passed++;
    // ANT-863 B2: well-formed V3 withdraw_token (disc 2, fresh signature over
    // the identical accounts) must reject with V3Deprecated, never settle.
    {
      const v3Payload = withdrawPayloadV3(accountId32, 5, ttAmount, tokenAtaBytes, ttExpiry, POLICY_V1, smartToken.address.toBuffer());
      const v3A = makeAssertion(v3Payload);
      const v3Sig = lowS(crypto.sign("sha256", v3A.messageData, { key: k2, dsaEncoding: "ieee-p1363" }));
      await expectCustom(new Transaction().add(new TransactionInstruction({
        keys: [
          { pubkey: pda, isSigner: false, isWritable: true },
          { pubkey: smartToken.address, isSigner: false, isWritable: true },
          { pubkey: mint, isSigner: false, isWritable: false },
          { pubkey: destToken.address, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROG, isSigner: false, isWritable: false },
          { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
          { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
          { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
        ],
        programId: PROGRAM,
        data: wdData(2, [u64(5), u64(ttAmount), tokenAtaBytes, i64(ttExpiry), u16(POLICY_V1), u64(ttNet)], v3A.clientDataJSON),
      }), buildSecpIx(compressedPub(p2), v3Sig, v3A.messageData)), [rentPayer], "V3 withdraw_token rejected (V3Deprecated)", V3_DEPRECATED_HEX);
    }
  }

  // ---- generic execute (disc 13 V4) — SPL transfer via CPI with the PDA as authority ----
  // Nonce is 5 (withdraw 0, rotate 1, withdraw 2, dust 3, token 4); authority is k2.
  {
    const TOKEN_PROG = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const mintAuth = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(mintAuth.publicKey, LAMPORTS_PER_SOL), "confirmed");
    const mint = await createMint(conn, mintAuth, mintAuth.publicKey, null, 6);
    const smartToken = await getOrCreateAssociatedTokenAccount(conn, mintAuth, mint, pda, true);
    const destToken = await getOrCreateAssociatedTokenAccount(conn, mintAuth, mint, dest.publicKey);
    await mintTo(conn, mintAuth, mint, smartToken.address, mintAuth, 5_000_000);
    const exAmount = 1_000_000n;
    // Token Transfer: accounts [source, destination, authority=PDA], data [3 ‖ amount].
    const exData = Buffer.concat([Buffer.from([3]), u64(exAmount)]);
    const exMetas = [
      [smartToken.address.toBuffer(), FLAG_W],
      [destToken.address.toBuffer(), FLAG_W],
      [pda.toBuffer(), FLAG_S],
    ];
    const exExpiry = exp();
    // Shape-faithful fee estimate (same 2-ix layout, same signer count).
    const exProbe = executeIx(pda, rentPayer.publicKey, 5, TOKEN_PROG.toBuffer(), exMetas, exData, POLICY_V1, 0n, 0n, exExpiry, { privateKey: k2, publicKey: p2 }, accountId32);
    exProbe.feePayer = rentPayer.publicKey;
    exProbe.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    const exEst = BigInt((await conn.getFeeForMessage(exProbe.compileMessage(), "confirmed")).value ?? 0);
    assert.ok(exEst > 0n, "estimate is nonzero");
    // Attest the estimate exactly (proves quotes land); nonce 5.
    const exTreasuryBefore = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
    const exTx = executeIx(pda, rentPayer.publicKey, 5, TOKEN_PROG.toBuffer(), exMetas, exData, POLICY_V1, exEst, exEst * 2n, exExpiry, { privateKey: k2, publicKey: p2 }, accountId32);
    let exSig = null;
    try {
      exSig = await sendAndConfirmTransaction(conn, exTx, [rentPayer], { commitment: "confirmed", skipPreflight: true });
      results.push("PASS execute SPL transfer via generic CPI"); passed++;
    } catch (e) {
      const logs = await e.getLogs?.(conn).catch(() => null);
      console.error("LOGS execute:", logs ? logs.join(" | ") : "(no logs)");
      results.push(`FAIL execute SPL transfer via generic CPI: ${String(e.message).split("\n")[0]}`); failed++;
    }
    if (exSig) {
      const smartBal = (await conn.getTokenAccountBalance(smartToken.address)).value.amount;
      const destBal = (await conn.getTokenAccountBalance(destToken.address)).value.amount;
      assert.equal(smartBal, "4000000", "execute debited the PDA-owned source");
      assert.equal(destBal, "1000000", "execute credited the destination");
      const exTreasuryAfter = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
      assert.equal(exTreasuryAfter - exTreasuryBefore, Number(protocolFeeOf(exEst)), "execute protocol fee exact");
      results.push("PASS execute token balances + protocol fee"); passed++;
      // Fee accuracy: quoted estimate vs landed meta.fee must agree within 10%.
      const landed = await conn.getTransaction(exSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      const actual = BigInt(landed.meta.fee);
      const driftPct = exEst >= actual
        ? Number(((exEst - actual) * 100n) / actual)
        : Number(((actual - exEst) * 100n) / actual);
      assert.ok(driftPct <= 10, `fee accuracy within 10% (est=${exEst} actual=${actual})`);
      results.push(`PASS execute fee accuracy (est=${exEst} actual=${actual})`);
    }
    // ANT-863 B2: well-formed V3 execute (disc 6, fresh signature over the
    // identical call) must reject with V3Deprecated, never settle.
    {
      const call = execCall(TOKEN_PROG.toBuffer(), exMetas, exData);
      const s = signPayload({ privateKey: k2, publicKey: p2 }, executePayloadV3(accountId32, 6, exExpiry, POLICY_V1, sha256(call)));
      const metaBytes = Buffer.concat(exMetas.flatMap(([a, f]) => [a, Buffer.from([f])]));
      await expectCustom(new Transaction().add(new TransactionInstruction({
        keys: [
          { pubkey: pda, isSigner: false, isWritable: true },
          { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
          { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROG, isSigner: false, isWritable: false },
          { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
          { pubkey: smartToken.address, isSigner: false, isWritable: true },
          { pubkey: destToken.address, isSigner: false, isWritable: true },
        ],
        programId: PROGRAM,
        data: wdData(6, [u64(6), TOKEN_PROG.toBuffer(), Buffer.from([exMetas.length]), metaBytes, u16(exData.length), exData, i64(exExpiry), u16(POLICY_V1), u64(100_000n)], s.clientDataJSON),
      }), buildSecpIx(s.comp, s.sig, s.messageData)), [rentPayer], "V3 execute rejected (V3Deprecated)", V3_DEPRECATED_HEX);
    }
    // Self-call denies even with a correctly signed payload (nonce 6 never burns).
    const selfMetas = [[pda.toBuffer(), FLAG_S]];
    await expectErr(
      executeIx(pda, rentPayer.publicKey, 6, PROGRAM.toBuffer(), selfMetas, Buffer.alloc(0), POLICY_V1, 100_000n, 150_000n, exp(), { privateKey: k2, publicKey: p2 }, accountId32),
      [rentPayer],
      "execute self-target rejected (InvalidTarget)",
    );
    // No PDA delegation denies (correctly signed, but the call cannot act as the user).
    await expectErr(
      executeIx(pda, rentPayer.publicKey, 6, TOKEN_PROG.toBuffer(), [[smartToken.address.toBuffer(), FLAG_W]], exData, POLICY_V1, 100_000n, 150_000n, exp(), { privateKey: k2, publicKey: p2 }, accountId32),
      [rentPayer],
      "execute without PDA delegation rejected (Unauthorized)",
    );
    // Call substitution denies: sign amount A, submit amount B.
    {
      const otherData = Buffer.concat([Buffer.from([3]), u64(2_000_000n)]);
      const call = execCall(TOKEN_PROG.toBuffer(), exMetas, exData);
      const s = signPayload({ privateKey: k2, publicKey: p2 }, executePayloadV4(accountId32, 6, exExpiry, POLICY_V1, 150_000n, sha256(call)));
      const metaBytes = Buffer.concat(exMetas.flatMap(([a, f]) => [a, Buffer.from([f])]));
      const subIx = new TransactionInstruction({
        keys: [
          { pubkey: pda, isSigner: false, isWritable: true },
          { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
          { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROG, isSigner: false, isWritable: false },
          { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
          { pubkey: smartToken.address, isSigner: false, isWritable: true },
          { pubkey: destToken.address, isSigner: false, isWritable: true },
        ],
        programId: PROGRAM,
        data: wdData(13, [u64(6), TOKEN_PROG.toBuffer(), Buffer.from([exMetas.length]), metaBytes, u16(otherData.length), otherData, i64(exExpiry), u16(POLICY_V1), u64(100_000n), u64(150_000n)], s.clientDataJSON),
      });
      await expectErr(new Transaction().add(subIx, buildSecpIx(s.comp, s.sig, s.messageData)), [rentPayer], "execute call substitution rejected (InvalidChallenge)");
    }

    // ---- V5 execute (disc 21): fee-capped layout + signed max_total_fee ----
    {
      const v5CallData = exData;
      const v5Call = execCall(TOKEN_PROG.toBuffer(), exMetas, v5CallData);
      const v5CallHash = sha256(v5Call);
      const v5Expiry = exp();
      const v5MetaBytes = Buffer.concat(exMetas.flatMap(([a, f]) => [a, Buffer.from([f])]));
      const v5Ix = (nonce, networkFee, maxTotalFee, sig) => new TransactionInstruction({
        keys: [
          { pubkey: pda, isSigner: false, isWritable: true },
          { pubkey: rentPayer.publicKey, isSigner: true, isWritable: true },
          { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROG, isSigner: false, isWritable: false },
          { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
          { pubkey: smartToken.address, isSigner: false, isWritable: true },
          { pubkey: destToken.address, isSigner: false, isWritable: true },
        ],
        programId: PROGRAM,
        data: wdData(21, [u64(nonce), TOKEN_PROG.toBuffer(), Buffer.from([exMetas.length]), v5MetaBytes, u16(v5CallData.length), v5CallData, i64(v5Expiry), u16(POLICY_V1), u64(networkFee), u64(maxTotalFee)], sig.clientDataJSON),
      });
      // WP1: relayer inflates network_fee above the signed max_total_fee →
      // FeeExceedsMax (0xc) before nonce burn / CPI.
      {
        const cap = 150_000n;
        const inflatedNet = 1_000_000n;
        const payload = executePayloadV5(accountId32, 6, v5Expiry, POLICY_V1, cap, v5CallHash);
        const s = signPayload({ privateKey: k2, publicKey: p2 }, payload);
        await expectCustom(new Transaction().add(v5Ix(6, inflatedNet, cap, s), buildSecpIx(s.comp, s.sig, s.messageData)), [rentPayer], "V5 execute inflated network_fee rejected (FeeExceedsMax)", FEE_EXCEEDS_MAX_HEX);
      }
      // Valid V5 execute at the same nonce 6 with the new encoding.
      {
        const net = exEst;
        const cap = exEst * 2n;
        const payload = executePayloadV5(accountId32, 6, v5Expiry, POLICY_V1, cap, v5CallHash);
        const s = signPayload({ privateKey: k2, publicKey: p2 }, payload);
        const tBefore = (await conn.getAccountInfo(TREASURY_PDA)).lamports;
        const smartBefore = BigInt((await conn.getTokenAccountBalance(smartToken.address)).value.amount);
        await expectOk(new Transaction().add(v5Ix(6, net, cap, s), buildSecpIx(s.comp, s.sig, s.messageData)), [rentPayer], "V5 execute valid (fee-capped layout)");
        assert.equal((await conn.getAccountInfo(TREASURY_PDA)).lamports - tBefore, Number(protocolFeeOf(net)), "V5 execute protocol fee exact");
        assert.equal(smartBefore - BigInt((await conn.getTokenAccountBalance(smartToken.address)).value.amount), exAmount, "V5 execute moved the signed token amount");
      }
    }
  }

  console.log(results.join("\n"));
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
  console.log("INTEGRATION OK");
}
main().catch((e) => { console.log(results.join("\n")); console.error("FAIL", e); process.exit(1); });
