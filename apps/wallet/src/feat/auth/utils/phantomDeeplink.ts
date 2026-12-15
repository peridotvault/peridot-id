import bs58 from "bs58";
import nacl from "tweetnacl";
import { bytesToBase64, type PeridotClient } from "@peridotvault/pid-sdk-js";

/**
 * Phantom mobile login/link via universal links (Solana only).
 *
 * Safari and installed PWAs have no injected provider, so the user approves in
 * the Phantom app. Phantom redirects to an HTTPS callback, which the OS may
 * open in the default browser rather than the PWA — a separate storage context.
 * The callback page therefore posts the encrypted response to a short-lived
 * API mailbox and the PWA polls it with a key that never leaves the device.
 *
 * The x25519 keypair + session live in localStorage for the two hops:
 * connect → challenge → signMessage → verify.
 */
const STORAGE_KEY = "pid_phantom_dl";
const CALLBACK_PARAMS = ["data", "nonce", "phantom_encryption_public_key", "errorCode", "errorMessage"] as const;

export type PhantomAction = "login" | "link";

interface PendingFlow {
  action: PhantomAction;
  phase: "connect" | "sign";
  secretKey: number[];
  publicKey: string;
  flowId?: string;
  pollKey?: string;
  phantomEncryptionPublicKey?: string;
  session?: string;
  address?: string;
  challengeId?: string;
}

export type PhantomReturn =
  | { kind: "connect"; action: PhantomAction; address: string }
  | { kind: "sign"; action: PhantomAction; challengeId: string; signature: string }
  | { kind: "error"; action: PhantomAction; message: string };

function readPending(): PendingFlow | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PendingFlow) : null;
  } catch {
    return null;
  }
}

function writePending(pending: PendingFlow): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // private mode: the flow will fail on resume and report an error there
  }
}

export function clearPhantomFlow(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** True when a Phantom flow for this action is waiting for its callback. */
export function hasPendingPhantom(action: PhantomAction): boolean {
  const pending = readPending();
  return pending !== null && pending.action === action;
}

async function createMailbox(peridot: PeridotClient): Promise<{ id: string; pollKey: string }> {
  const res = await peridot.post<{ id: string; pollKey: string }>("/v1/auth/wallet/deeplink-callbacks", {});
  const data = res.ok ? (res.data as { id?: string; pollKey?: string }) : null;
  const id = data?.id;
  const pollKey = data?.pollKey;
  if (!id || !pollKey) throw new Error("Couldn't start wallet sign-in — try again.");
  return { id, pollKey };
}

/** Callback URL opened by the OS; main.tsx renders it without booting the app. */
function callbackLink(flowId: string): string {
  return `${window.location.origin}/wallet-callback?flow=${encodeURIComponent(flowId)}`;
}

/** Redirect to Phantom to approve the connection. Returns only by redirecting the page. */
export async function startPhantomConnect(peridot: PeridotClient, action: PhantomAction = "login"): Promise<void> {
  const mailbox = await createMailbox(peridot);
  const keypair = nacl.box.keyPair();
  const publicKey = bs58.encode(keypair.publicKey);
  writePending({
    action,
    phase: "connect",
    secretKey: Array.from(keypair.secretKey),
    publicKey,
    flowId: mailbox.id,
    pollKey: mailbox.pollKey,
  });
  const params = new URLSearchParams({
    app_url: window.location.origin,
    dapp_encryption_public_key: publicKey,
    redirect_link: callbackLink(mailbox.id),
    cluster: "mainnet-beta",
  });
  window.location.assign(`https://phantom.com/ul/v1/connect?${params.toString()}`);
}

function decodePayload(payload: Record<string, string>, pending: PendingFlow): PhantomReturn | null {
  const { data, nonce, errorCode, errorMessage } = payload;
  const phantomKey = payload.phantom_encryption_public_key ?? pending.phantomEncryptionPublicKey;
  if (errorCode || errorMessage) {
    clearPhantomFlow();
    return { kind: "error", action: pending.action, message: errorMessage || "Phantom request was cancelled." };
  }
  if (!data || !nonce || !phantomKey) {
    clearPhantomFlow();
    return { kind: "error", action: pending.action, message: "Phantom returned an incomplete response — try again." };
  }

  let decoded: Record<string, unknown>;
  try {
    const opened = nacl.box.open(
      bs58.decode(data),
      bs58.decode(nonce),
      bs58.decode(phantomKey),
      Uint8Array.from(pending.secretKey),
    );
    if (!opened) throw new Error("decrypt failed");
    decoded = JSON.parse(new TextDecoder().decode(opened)) as Record<string, unknown>;
  } catch {
    clearPhantomFlow();
    return { kind: "error", action: pending.action, message: "Couldn't read Phantom's response — try again." };
  }

  if (pending.phase === "connect") {
    if (typeof decoded.public_key !== "string" || typeof decoded.session !== "string") {
      clearPhantomFlow();
      return { kind: "error", action: pending.action, message: "Phantom returned an incomplete response — try again." };
    }
    // Next hop gets its own mailbox; drop the spent one so polling cannot replay it.
    writePending({
      ...pending,
      phase: "sign",
      flowId: undefined,
      pollKey: undefined,
      address: decoded.public_key,
      session: decoded.session,
      phantomEncryptionPublicKey: phantomKey,
    });
    return { kind: "connect", action: pending.action, address: decoded.public_key };
  }

  if (typeof decoded.signature !== "string" || !pending.challengeId) {
    clearPhantomFlow();
    return { kind: "error", action: pending.action, message: "Phantom returned an incomplete response — try again." };
  }
  const { challengeId, action } = pending;
  clearPhantomFlow();
  // Phantom encodes the Ed25519 signature in base58; the API verifies base64.
  return { kind: "sign", action, challengeId, signature: bytesToBase64(bs58.decode(decoded.signature)) };
}

/**
 * Check for Phantom's response: from the current URL (same-tab return) or from
 * the API mailbox (callback landed in another browser context). Null while the
 * user has not finished in Phantom yet.
 */
export async function consumePhantomReturn(peridot: PeridotClient, action: PhantomAction): Promise<PhantomReturn | null> {
  const pending = readPending();
  if (!pending || pending.action !== action) return null;

  const url = new URL(window.location.href);
  if (CALLBACK_PARAMS.some((key) => url.searchParams.has(key))) {
    const payload: Record<string, string> = {};
    for (const key of CALLBACK_PARAMS) {
      const value = url.searchParams.get(key);
      if (value) payload[key] = value;
    }
    for (const key of CALLBACK_PARAMS) url.searchParams.delete(key);
    window.history.replaceState(null, "", url.toString());
    return decodePayload(payload, pending);
  }

  if (!pending.flowId || !pending.pollKey) return null;
  const res = await peridot.get<{
    status?: "pending" | "ready";
    payload?: Record<string, string>;
  }>(`/v1/auth/wallet/deeplink-callbacks/${encodeURIComponent(pending.flowId)}?key=${encodeURIComponent(pending.pollKey)}`);
  if (!res.ok) {
    const status = (res.data as { statusCode?: number } | undefined)?.statusCode;
    if (status === 404) {
      clearPhantomFlow();
      return { kind: "error", action, message: "This sign-in link expired — try again." };
    }
    return null;
  }
  const data = res.data as { status?: "pending" | "ready"; payload?: Record<string, string> };
  if (data.status !== "ready" || !data.payload) return null;
  return decodePayload(data.payload, pending);
}

/** Redirect to Phantom to sign the login/link challenge. Returns only by redirecting the page. */
export async function continuePhantomSign(peridot: PeridotClient, message: string, challengeId: string): Promise<void> {
  const pending = readPending();
  if (!pending || pending.phase !== "sign" || !pending.session || !pending.phantomEncryptionPublicKey) {
    clearPhantomFlow();
    throw new Error("Phantom session expired — try again.");
  }
  const mailbox = await createMailbox(peridot);
  writePending({ ...pending, challengeId, flowId: mailbox.id, pollKey: mailbox.pollKey });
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
    redirect_link: callbackLink(mailbox.id),
    payload: bs58.encode(encrypted),
  });
  window.location.assign(`https://phantom.com/ul/v1/signMessage?${params.toString()}`);
}
