// Guardian time-lock recovery adversarial suite (SVM smart-account).
//
// Runs against an ISOLATED local `solana-test-validator` (dummy fixtures
// only — no mainnet, no user funds). Covers the on-chain recovery model:
//   - SetGuardian creates the 34-byte guardian-config PDA (revision 1)
//   - InitiateRecovery (guardian signer only) creates the 76-byte recovery
//     ticket with deadline = now + RECOVERY_DELAY_SECS (3 days), new_authority,
//     old_authority and guardian_revision; re-initiation overwrites a valid
//     ticket; wrong signer / disabled guardian rejected
//   - Premature FinalizeRecovery rejected (RecoveryNotReady = 40)
//   - CancelRecovery (owner passkey) refunds ticket rent and closes the ticket
//   - Stale guardian revision after SetGuardian rejects finalize (RecoveryStale = 39)
//   - Stale old_authority after owner rotation rejects finalize (RecoveryStale = 39)
//
// NOT live-provable on a fixed-clock validator (chain time cannot be warped):
// finalize SUCCESS after the 3-day deadline (sets authority, bumps session
// generation, refunds ticket rent, closes ticket). That leg is covered by host
// tests (`state::check_recovery_mature`, codecs, effects pins) and the shared
// pure matcher; a testnet soak can wait out RECOVERY_DELAY_SECS.
//
// Usage (isolated ports — never the default 8899/8000 shared validator):
//   export PATH="$HOME/.local/share/solana/install/releases/2.3.13/solana-release/bin:$PATH"
//   cd contracts/svm
//   ./fresh-ledger.sh /tmp/ledger-rec 18999
//   cd smart-account && cargo build-sbf
//   solana program deploy ../target/deploy/peridot_smart_account.so \
//     --program-id ../target/deploy/peridot_smart_account-keypair.json --url http://127.0.0.1:18999
//   node tests/recovery.mjs <program-id> [rpc-url]
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, TransactionInstruction } from "@solana/web3.js";

const PROGRAM = new PublicKey(process.argv[2] || "CiwLJ1hMNjSRdZj2yMVt9BseRTjVd4pjz7Mxr9yXf6NT");
const RPC = process.argv[3] || process.env.PID_RPC_URL || "http://127.0.0.1:18999";
const SECP = new PublicKey("Secp256r1SigVerify1111111111111111111111111");
const INSTRUCTIONS = new PublicKey("Sysvar1nstructions1111111111111111111111111");
const DOMAIN_V3 = Buffer.from("PID|SOLANA|SMART_ACCOUNT|v3");
const DOMAIN_V4 = Buffer.from("PID|SOLANA|SMART_ACCOUNT|v4");
const AUTH_PREFIX = crypto.createHash("sha256").update("test-rp").digest();
const N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");
const OP = { activateV4: 14, updateAuthority: 3, setGuardian: 38, initiateRecovery: 39, cancelRecovery: 40, finalizeRecovery: 41 };
const POLICY_V1 = 1;
const protocolFeeOf = (net) => (BigInt(net) * 5000n) / 10_000n;
const RECOVERY_DELAY_SECS = 259_200;
// PeridotError discriminants (errors.rs, additive after V3Deprecated = 37).
const ERR = { RecoveryNotFound: 38, RecoveryStale: 39, RecoveryNotReady: 40 };

const conn = new Connection(RPC, "confirmed");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();
const b64url = (b) => Buffer.from(b).toString("base64url");
const pidToSeed32 = (pid) => sha256(Buffer.from(pid.trim().toLowerCase(), "utf8"));
const keyHash = (authComp) => sha256(Buffer.from(authComp));
const vaultPda = (accountId32, authComp) => PublicKey.findProgramAddressSync(
  [Buffer.from("peridot_id"), Buffer.from("account"), accountId32, keyHash(authComp)], PROGRAM)[0];
const guardianPda = (accountId32, authComp) => PublicKey.findProgramAddressSync(
  [Buffer.from("peridot_id"), Buffer.from("guardian"), accountId32, keyHash(authComp)], PROGRAM)[0];
const recoveryPda = (accountId32, authComp) => PublicKey.findProgramAddressSync(
  [Buffer.from("peridot_id"), Buffer.from("recovery"), accountId32, keyHash(authComp)], PROGRAM)[0];
const [TREASURY_PDA] = PublicKey.findProgramAddressSync([Buffer.from("treasury")], PROGRAM);
const [CONFIG_PDA] = PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM);
const BPF_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const [PROGRAM_DATA_PDA] = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], BPF_LOADER);
function loadUpgradeAuthority() {
  const file = process.env.PID_UPGRADE_AUTHORITY_KEYPAIR || path.join(os.homedir(), ".config", "solana", "id.json");
  try {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
  } catch (e) {
    throw new Error(`need the program upgrade authority keypair (${file}): ${e.message}`);
  }
}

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
function authData() { return Buffer.concat([AUTH_PREFIX, Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]); }
function signPayload(keypair, payloadHash) {
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: b64url(payloadHash), origin: "test.invalid" }));
  const messageData = Buffer.concat([authData(), sha256(clientDataJSON)]);
  const sig = lowS(crypto.sign("sha256", messageData, { key: keypair.privateKey, dsaEncoding: "ieee-p1363" }));
  return { clientDataJSON, messageData, sig, comp: compressedPub(keypair.publicKey) };
}
function buildSecpIx(pubkeyComp, sigRaw, messageData) {
  const o = Buffer.alloc(14);
  o.writeUInt16LE(49, 0); o.writeUInt16LE(0xffff, 2); o.writeUInt16LE(16, 4);
  o.writeUInt16LE(0xffff, 6); o.writeUInt16LE(113, 8);
  o.writeUInt16LE(messageData.length, 10); o.writeUInt16LE(0xffff, 12);
  return new TransactionInstruction({ keys: [], programId: SECP, data: Buffer.concat([Buffer.from([1, 0]), o, pubkeyComp, sigRaw, messageData]) });
}
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };

let passed = 0, failed = 0;
const results = [];
async function expectOk(tx, signers, label) {
  try {
    tx.feePayer = signers[0].publicKey;
    await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed", skipPreflight: true });
    results.push(`PASS ${label}`); passed++;
  } catch (e) {
    const logs = await e.getLogs?.().catch(() => null);
    console.error(`LOGS ${label}:`, logs ? logs.join(" | ").slice(0, 600) : String(e.message).slice(0, 300));
    results.push(`FAIL ${label}`); failed++;
  }
}
/** Simulate and require a specific custom error discriminant (no state change). */
async function expectCustomError(tx, signers, label, expected) {
  try {
    tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    tx.feePayer = signers[0].publicKey;
    tx.sign(...signers);
    const sim = await conn.simulateTransaction(tx);
    const err = sim.value.err;
    let code = null;
    if (err && typeof err === "object" && Array.isArray(err.InstructionError)) {
      const detail = err.InstructionError[1];
      if (detail && typeof detail === "object" && "Custom" in detail) code = Number(detail.Custom);
    }
    if (err === null) {
      results.push(`FAIL ${label} (expected custom ${expected}, simulation succeeded)`); failed++;
    } else if (code === expected) {
      results.push(`PASS ${label}`); passed++;
    } else {
      results.push(`FAIL ${label} (expected custom ${expected}, got ${JSON.stringify(err)} logs=${(sim.value.logs || []).join(" | ").slice(0, 500)})`); failed++;
    }
  } catch (e) {
    results.push(`FAIL ${label} (simulate threw: ${String(e.message).slice(0, 300)})`); failed++;
  }
}

// ---- instruction builders (mirror set_guardian.rs / initiate_recovery.rs / cancel_recovery.rs / finalize_recovery.rs) ----
function activateIxV4(accountId32, authorityComp, policy, expiry, networkFee, maxTotalFee, relayerPub, pda, keypair) {
  const h = sha256(Buffer.concat([DOMAIN_V4, Buffer.from([OP.activateV4]), accountId32, authorityComp, u16(policy), u64(maxTotalFee), i64(expiry)]));
  const s = signPayload(keypair, h);
  return new Transaction().add(new TransactionInstruction({
    keys: [
      { pubkey: relayerPub, isSigner: true, isWritable: true },
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      { pubkey: PublicKey.findProgramAddressSync([Buffer.from("peridot_id"), Buffer.from("tombstone"), accountId32], PROGRAM)[0], isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([OP.activateV4]), accountId32, authorityComp, u16(policy), i64(expiry), u64(networkFee), u64(maxTotalFee), u16(s.clientDataJSON.length), s.clientDataJSON]),
  }), buildSecpIx(s.comp, s.sig, s.messageData));
}
function setGuardianIx(pda, config, accountId32, nonce, guardian32, expiry, relayerPub, keypair) {
  const h = sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.setGuardian]), accountId32, u64(nonce), guardian32, i64(expiry)]));
  const s = signPayload(keypair, h);
  return new Transaction().add(new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: relayerPub, isSigner: true, isWritable: true },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([OP.setGuardian]), u64(nonce), guardian32, i64(expiry), u16(s.clientDataJSON.length), s.clientDataJSON]),
  }), buildSecpIx(s.comp, s.sig, s.messageData));
}
function initiateIx(pda, config, ticket, guardianPub, newAuthComp) {
  return new Transaction().add(new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: ticket, isSigner: false, isWritable: true },
      { pubkey: guardianPub, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([OP.initiateRecovery]), newAuthComp]),
  }));
}
function cancelIx(pda, ticket, accountId32, nonce, expiry, keypair) {
  const h = sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.cancelRecovery]), accountId32, u64(nonce), i64(expiry)]));
  const s = signPayload(keypair, h);
  return new Transaction().add(new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: ticket, isSigner: false, isWritable: true },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([OP.cancelRecovery]), u64(nonce), i64(expiry), u16(s.clientDataJSON.length), s.clientDataJSON]),
  }), buildSecpIx(s.comp, s.sig, s.messageData));
}
function finalizeIx(pda, config, ticket) {
  return new Transaction().add(new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: ticket, isSigner: false, isWritable: true },
    ],
    programId: PROGRAM,
    data: Buffer.from([OP.finalizeRecovery]),
  }));
}
function rotateIx(pda, accountId32, nonce, newAuthComp, expiry, keypair) {
  const h = sha256(Buffer.concat([DOMAIN_V3, Buffer.from([OP.updateAuthority]), accountId32, u64(nonce), newAuthComp, i64(expiry)]));
  const s = signPayload(keypair, h);
  return new Transaction().add(new TransactionInstruction({
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: INSTRUCTIONS, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM,
    data: Buffer.concat([Buffer.from([OP.updateAuthority]), u64(nonce), newAuthComp, i64(expiry), u16(s.clientDataJSON.length), s.clientDataJSON]),
  }), buildSecpIx(s.comp, s.sig, s.messageData));
}

const payer = Keypair.generate();
const TAG = Date.now().toString(36);
const kv = () => crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const owner = kv();
const authOwner = compressedPub(owner.publicKey);
const newOwner = kv();
const authNew = compressedPub(newOwner.publicKey);
const otherOwner = kv();
const authOther = compressedPub(otherOwner.publicKey);
const guardian1 = Keypair.generate();
const guardian2 = Keypair.generate();
const stranger = Keypair.generate();
const guardian32 = (kp) => kp.publicKey.toBuffer();
const NETWORK_FEE = 100_000n;
const maxFee = NETWORK_FEE + protocolFeeOf(NETWORK_FEE);

const liveNow = async () => conn.getBlockTime(await conn.getSlot());
const fund = async (to, lamports) => {
  await conn.confirmTransaction(await sendAndConfirmTransaction(conn,
    new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports })),
    [payer], { commitment: "confirmed" }), "confirmed");
};

async function main() {
  await conn.confirmTransaction(await conn.requestAirdrop(payer.publicKey, 30e9), "confirmed");
  const adminKp = loadUpgradeAuthority();
  if ((await conn.getBalance(adminKp.publicKey)) < 1e9) {
    await conn.confirmTransaction(await conn.requestAirdrop(adminKp.publicKey, 2e9), "confirmed");
  }
  if (!(await conn.getAccountInfo(CONFIG_PDA))) {
    await sendAndConfirmTransaction(conn, new Transaction().add(new TransactionInstruction({
      keys: [
        { pubkey: adminKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
        { pubkey: TREASURY_PDA, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: PROGRAM, isSigner: false, isWritable: false },
        { pubkey: PROGRAM_DATA_PDA, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM,
      data: Buffer.concat([Buffer.from([15]), adminKp.publicKey.toBuffer()]),
    })), [adminKp], { commitment: "confirmed", skipPreflight: true });
  }
  await fund(guardian1.publicKey, 2e9);
  await fund(guardian2.publicKey, 2e9);
  console.log(`program ${PROGRAM.toBase58()} rpc ${RPC} tag ${TAG}`);

  // ---- 1. activate a vault under the owner passkey ----
  const id = pidToSeed32(`recovery-${TAG}@pid`);
  const pda = vaultPda(id, authOwner);
  const gConfig = guardianPda(id, authOwner);
  const ticket = recoveryPda(id, authOwner);
  await fund(pda, 2e9);
  const exp = await liveNow().then((t) => t + 300);
  await expectOk(activateIxV4(id, authOwner, POLICY_V1, exp, NETWORK_FEE, maxFee, payer.publicKey, pda, owner),
    [payer], "vault activates under owner passkey");

  // ---- 2. set guardian: creates 34-byte config PDA, revision 1, burns nonce ----
  await expectOk(setGuardianIx(pda, gConfig, id, 0n, guardian32(guardian1), exp, payer.publicKey, owner),
    [payer], "set_guardian creates guardian config (nonce 0 -> 1)");
  {
    const cfg = await conn.getAccountInfo(gConfig);
    assert.ok(cfg, "guardian config exists");
    assert.equal(cfg.data.length, 34, "guardian config is 34 bytes");
    assert.equal(cfg.data[0], 1, "version 1");
    assert.ok(Buffer.from(cfg.data.subarray(1, 33)).equals(guardian32(guardian1)), "guardian stored");
    assert.equal(cfg.data[33], 1, "revision 1");
    assert.equal((await conn.getAccountInfo(pda)).data.readBigUInt64LE(4), 1n, "vault nonce consumed");
    results.push("PASS guardian config layout"); passed++;
  }

  // ---- 3. only the configured guardian initiates; new_authority must be non-zero ----
  await expectCustomError(initiateIx(pda, gConfig, ticket, stranger.publicKey, authNew),
    [payer, stranger], "wrong guardian signer rejected (Unauthorized)", 2);
  await expectCustomError(initiateIx(pda, gConfig, ticket, guardian1.publicKey, Buffer.alloc(33)),
    [payer, guardian1], "zero new_authority rejected (Unauthorized)", 2);
  assert.equal(await conn.getAccountInfo(ticket), null, "no ticket created by rejected calls");

  const tInit = await liveNow();
  await expectOk(initiateIx(pda, gConfig, ticket, guardian1.publicKey, authNew),
    [payer, guardian1], "guardian initiates recovery");
  {
    const tk = await conn.getAccountInfo(ticket);
    assert.ok(tk, "recovery ticket exists");
    assert.equal(tk.data.length, 76, "ticket is 76 bytes");
    assert.equal(tk.data[0], 1, "ticket version 1");
    assert.ok(Buffer.from(tk.data.subarray(1, 34)).equals(authNew), "new_authority bound");
    assert.ok(Buffer.from(tk.data.subarray(34, 67)).equals(authOwner), "old_authority bound");
    const deadline = tk.data.readBigInt64LE(67);
    assert.ok(deadline >= BigInt(tInit + RECOVERY_DELAY_SECS - 5) && deadline <= BigInt(tInit + RECOVERY_DELAY_SECS + 600),
      `deadline = initiation + ${RECOVERY_DELAY_SECS}s (got ${deadline})`);
    assert.equal(tk.data[75], 1, "guardian_revision stamped = 1");
    results.push("PASS recovery ticket layout + 3-day deadline"); passed++;
  }

  // ---- 4. premature finalize fails (RecoveryNotReady) ----
  await expectCustomError(finalizeIx(pda, gConfig, ticket), [payer],
    "premature finalize rejected (RecoveryNotReady)", ERR.RecoveryNotReady);
  {
    const st = await conn.getAccountInfo(pda);
    assert.ok(Buffer.from(st.data.subarray(12, 45)).equals(authOwner), "vault authority unchanged");
  }

  // ---- 5. guardian may overwrite a valid pending ticket (restart recovery) ----
  await expectOk(initiateIx(pda, gConfig, ticket, guardian1.publicKey, authOther),
    [payer, guardian1], "guardian overwrites pending recovery ticket");
  {
    const tk = await conn.getAccountInfo(ticket);
    assert.ok(Buffer.from(tk.data.subarray(1, 34)).equals(authOther), "ticket now names replacement authority");
    assert.ok(Buffer.from(tk.data.subarray(34, 67)).equals(authOwner), "old_authority still current");
    assert.equal(tk.data[75], 1, "guardian_revision still 1");
    results.push("PASS guardian restart overwrites pending ticket"); passed++;
  }

  // ---- 6. owner cancels: nonce burned, ticket rent refunded, ticket closed ----
  const vaultBefore = (await conn.getAccountInfo(pda)).lamports;
  await expectOk(cancelIx(pda, ticket, id, 1n, exp, owner),
    [payer], "owner passkey cancels pending recovery");
  {
    assert.equal(await conn.getAccountInfo(ticket), null, "ticket closed");
    const st = await conn.getAccountInfo(pda);
    assert.equal(st.data.readBigUInt64LE(4), 2n, "vault nonce consumed by cancel");
    assert.ok(st.lamports > vaultBefore, "ticket rent refunded into vault");
    assert.ok(Buffer.from(st.data.subarray(12, 45)).equals(authOwner), "authority unchanged by cancel");
    results.push("PASS cancel recovery refunds ticket rent"); passed++;
  }
  await expectCustomError(cancelIx(pda, ticket, id, 2n, exp, owner), [payer],
    "ticketless cancel rejected (RecoveryNotFound)", ERR.RecoveryNotFound);
  await expectCustomError(finalizeIx(pda, gConfig, ticket), [payer],
    "ticketless finalize rejected (RecoveryNotFound)", ERR.RecoveryNotFound);

  // ---- 7. stale guardian revision: SetGuardian after initiate makes ticket stale ----
  await expectOk(initiateIx(pda, gConfig, ticket, guardian1.publicKey, authNew),
    [payer, guardian1], "guardian initiates again (rev 1)");
  await expectOk(setGuardianIx(pda, gConfig, id, 2n, guardian32(guardian2), exp, payer.publicKey, owner),
    [payer], "owner rotates guardian (config revision 1 -> 2)");
  {
    const cfg = await conn.getAccountInfo(gConfig);
    assert.equal(cfg.data[33], 2, "guardian config revision 2");
    assert.ok(Buffer.from(cfg.data.subarray(1, 33)).equals(guardian32(guardian2)), "new guardian stored");
  }
  await expectCustomError(finalizeIx(pda, gConfig, ticket), [payer],
    "finalize with stale guardian_revision rejected (RecoveryStale)", ERR.RecoveryStale);
  // Old guardian is dead; new guardian can overwrite with the current revision.
  await expectCustomError(initiateIx(pda, gConfig, ticket, guardian1.publicKey, authOther),
    [payer, guardian1], "old guardian cannot re-initiate (Unauthorized)", 2);
  await expectOk(initiateIx(pda, gConfig, ticket, guardian2.publicKey, authNew),
    [payer, guardian2], "new guardian initiates (rev 2)");
  {
    const tk = await conn.getAccountInfo(ticket);
    assert.equal(tk.data[75], 2, "guardian_revision stamped = 2");
  }
  // Cancel requires the owner passkey at nonce 3 (rotation not yet done).
  await expectOk(cancelIx(pda, ticket, id, 3n, exp, owner),
    [payer], "owner cancels after guardian rotation");

  // ---- 8. stale old_authority: owner rotation makes a pending recovery stale ----
  await expectOk(initiateIx(pda, gConfig, ticket, guardian2.publicKey, authNew),
    [payer, guardian2], "guardian initiates before owner rotation (rev 2)");
  const tRotate = await liveNow();
  await expectOk(rotateIx(pda, id, 4n, authNew, tRotate + 300, owner),
    [payer], "owner rotates authority to new passkey (nonce 4 -> 5)");
  {
    const st = await conn.getAccountInfo(pda);
    assert.ok(Buffer.from(st.data.subarray(12, 45)).equals(authNew), "authority rotated");
    assert.equal(st.data[3], 1, "session generation bumped");
  }
  await expectCustomError(finalizeIx(pda, gConfig, ticket), [payer],
    "finalize with stale old_authority rejected (RecoveryStale)", ERR.RecoveryStale);
  // Old owner can no longer cancel; new owner cancels (nonce 5 -> 6).
  await expectCustomError(cancelIx(pda, ticket, id, 5n, exp, owner),
    [payer], "old owner cannot cancel after rotation (Unauthorized)", 2);
  await expectOk(cancelIx(pda, ticket, id, 5n, exp, newOwner),
    [payer], "new owner cancels pending recovery (nonce 5 -> 6)");

  // ---- 9. zero guardian disables recovery; revision still bumps ----
  await expectOk(setGuardianIx(pda, gConfig, id, 6n, Buffer.alloc(32), exp, payer.publicKey, newOwner),
    [payer], "set_guardian to zero disables recovery (nonce 6 -> 7)");
  {
    const cfg = await conn.getAccountInfo(gConfig);
    assert.equal(cfg.data[33], 3, "revision still bumps on zero guardian (3)");
    assert.ok(Buffer.from(cfg.data.subarray(1, 33)).equals(Buffer.alloc(32)), "guardian zeroed");
  }
  await expectCustomError(initiateIx(pda, gConfig, ticket, guardian2.publicKey, authOther),
    [payer, guardian2], "disabled guardian cannot initiate (Unauthorized)", 2);

  console.log(results.join("\n"));
  console.log(`RECOVERY DONE: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });
