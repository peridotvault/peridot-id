import bs58 from "bs58";
import nacl from "tweetnacl";
import { bytesToBase64 } from "@peridotvault/pid-sdk-js";

/**
 * Phantom mobile login via universal links (Solana only).
 *
 * Safari and installed PWAs have no injected provider, so the user approves in
 * the Phantom app and Phantom redirects back to this origin with an encrypted
 * response. The x25519 keypair + session live in sessionStorage for the two
 * redirects: connect → challenge → signMessage → verify.
 */
const STORAGE_KEY = "pid_phantom_dl";
const CALLBACK_PARAMS = ["data", "nonce", "phantom_encryption_public_key", "errorCode", "errorMessage"] as const;

interface PendingFlow {
  phase: "connect" | "sign";
  secretKey: number[];
  publicKey: string;
  phantomEncryptionPublicKey?: string;
  session?: string;
  address?: string;
  challengeId?: string;
}

export type PhantomReturn =
  | { kind: "connect"; address: string }
  | { kind: "sign"; challengeId: string; signature: string }
  | { kind: "error"; message: string };

function readPending(): PendingFlow | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PendingFlow) : null;
  } catch {
    return null;
  }
}

function writePending(pending: PendingFlow): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // private mode: the redirect will fail on resume, surfaced as an error there
  }
}

export function clearPhantomFlow(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** Current URL without Phantom's callback params — used as redirect_link and kept as app_url. */
function redirectLink(): string {
  const url = new URL(window.location.href);
  for (const key of CALLBACK_PARAMS) url.searchParams.delete(key);
  url.hash = "";
  return url.toString();
}

/** Redirect to Phantom to approve the connection. Returns only by redirecting the page. */
export function startPhantomConnect(): void {
  const keypair = nacl.box.keyPair();
  const publicKey = bs58.encode(keypair.publicKey);
  writePending({ phase: "connect", secretKey: Array.from(keypair.secretKey), publicKey });
  const params = new URLSearchParams({
    app_url: window.location.origin,
    dapp_encryption_public_key: publicKey,
    redirect_link: redirectLink(),
    cluster: "mainnet-beta",
  });
  window.location.assign(`https://phantom.com/ul/v1/connect?${params.toString()}`);
}

/** Read + decrypt Phantom's redirect response, then clean the callback params from the URL. */
export function consumePhantomReturn(): PhantomReturn | null {
  const pending = readPending();
  if (!pending) return null;
  const url = new URL(window.location.href);
  if (!CALLBACK_PARAMS.some((key) => url.searchParams.has(key))) return null;
  const errorCode = url.searchParams.get("errorCode");
  const errorMessage = url.searchParams.get("errorMessage");
  const data = url.searchParams.get("data");
  const nonce = url.searchParams.get("nonce");
  const phantomKey = url.searchParams.get("phantom_encryption_public_key") ?? pending.phantomEncryptionPublicKey;
  for (const key of CALLBACK_PARAMS) url.searchParams.delete(key);
  window.history.replaceState(null, "", url.toString());

  if (errorCode || errorMessage) {
    clearPhantomFlow();
    return { kind: "error", message: errorMessage || "Phantom request was cancelled." };
  }
  if (!data || !nonce || !phantomKey) {
    clearPhantomFlow();
    return { kind: "error", message: "Phantom returned an incomplete response — try again." };
  }

  let payload: Record<string, unknown>;
  try {
    const opened = nacl.box.open(
      bs58.decode(data),
      bs58.decode(nonce),
      bs58.decode(phantomKey),
      Uint8Array.from(pending.secretKey),
    );
    if (!opened) throw new Error("decrypt failed");
    payload = JSON.parse(new TextDecoder().decode(opened)) as Record<string, unknown>;
  } catch {
    clearPhantomFlow();
    return { kind: "error", message: "Couldn't read Phantom's response — try again." };
  }

  if (pending.phase === "connect") {
    if (typeof payload.public_key !== "string" || typeof payload.session !== "string") {
      clearPhantomFlow();
      return { kind: "error", message: "Phantom returned an incomplete response — try again." };
    }
    writePending({
      ...pending,
      phase: "sign",
      address: payload.public_key,
      session: payload.session,
      phantomEncryptionPublicKey: phantomKey,
    });
    return { kind: "connect", address: payload.public_key };
  }

  if (typeof payload.signature !== "string" || !pending.challengeId) {
    clearPhantomFlow();
    return { kind: "error", message: "Phantom returned an incomplete response — try again." };
  }
  const challengeId = pending.challengeId;
  clearPhantomFlow();
  // Phantom encodes the Ed25519 signature in base58; the API verifies base64.
  return { kind: "sign", challengeId, signature: bytesToBase64(bs58.decode(payload.signature)) };
}

/** Redirect to Phantom to sign the login challenge. Returns only by redirecting the page. */
export function continuePhantomSign(message: string, challengeId: string): void {
  const pending = readPending();
  if (!pending || pending.phase !== "sign" || !pending.session || !pending.phantomEncryptionPublicKey) {
    clearPhantomFlow();
    throw new Error("Phantom session expired — try again.");
  }
  writePending({ ...pending, challengeId });
  const payload = {
    message: bs58.encode(new TextEncoder().encode(message)),
    session: pending.session,
    display: "utf8",
  };
  const nonce = nacl.randomBytes(24);
  const encrypted = nacl.box(
    new TextEncoder().encode(JSON.stringify(payload)),
    nonce,
    bs58.decode(pending.phantomEncryptionPublicKey),
    Uint8Array.from(pending.secretKey),
  );
  const params = new URLSearchParams({
    dapp_encryption_public_key: pending.publicKey,
    nonce: bs58.encode(nonce),
    redirect_link: redirectLink(),
    payload: bs58.encode(encrypted),
  });
  window.location.assign(`https://phantom.com/ul/v1/signMessage?${params.toString()}`);
}
