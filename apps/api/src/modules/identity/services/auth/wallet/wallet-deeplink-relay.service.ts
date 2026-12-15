import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Short-lived mailbox for phone-wallet redirect callbacks.
 *
 * An installed PWA on iOS has its own storage, so the browser tab Phantom /
 * MetaMask opens with the callback payload cannot decrypt it or hand it back
 * through localStorage. The app creates a mailbox, the redirect target posts
 * the (already end-to-end encrypted) callback query to it, and the PWA polls
 * it with a secret key kept only on the device.
 *
 * In memory on purpose: a pending login lives seconds, a restart just means
 * the user retries, and no durable data is involved.
 */
interface Entry {
  pollKey: string;
  payload?: Record<string, string>;
  expiresAt: number;
}

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 2000;

@Injectable()
export class WalletDeeplinkRelayService {
  private readonly entries = new Map<string, Entry>();

  private sweep(): void {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(id);
    }
    while (this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  create(): { id: string; pollKey: string; expiresInMs: number } {
    this.sweep();
    const id = randomBytes(18).toString("base64url");
    const pollKey = randomBytes(24).toString("base64url");
    this.entries.set(id, { pollKey, expiresAt: Date.now() + TTL_MS });
    return { id, pollKey, expiresInMs: TTL_MS };
  }

  submit(id: string, payload: Record<string, string>): { ok: true } {
    const entry = this.entries.get(id);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.entries.delete(id);
      throw new NotFoundException("This sign-in link has expired — start again from the app.");
    }
    if (entry.payload) throw new BadRequestException("This sign-in link was already used");
    entry.payload = payload;
    return { ok: true };
  }

  poll(id: string, key: string): { status: "pending" } | { status: "ready"; payload: Record<string, string> } {
    const entry = this.entries.get(id);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.entries.delete(id);
      throw new NotFoundException("This sign-in link has expired — start again from the app.");
    }
    const a = Buffer.from(entry.pollKey);
    const b = Buffer.from(key ?? "");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new NotFoundException("Sign-in link not found");
    }
    return entry.payload ? { status: "ready", payload: entry.payload } : { status: "pending" };
  }
}
