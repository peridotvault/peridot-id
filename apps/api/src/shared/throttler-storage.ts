import { Injectable } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

interface Entry {
  /** Hit timestamps (ms) within the current window; oldest first. */
  hits: number[];
  blockedUntil: number;
  ttl: number;
}

export interface BoundedThrottlerStorageOptions {
  /** Hard key cap; oldest (least-recently-used) entries are evicted above it. */
  maxEntries?: number;
  /** Run an expired-key sweep every N increments. */
  sweepEvery?: number;
  now?: () => number;
}

/**
 * Variable-rate-limit storage with no per-hit timers: hits are timestamped and
 * pruned lazily, and the key map is swept + LRU-capped so bot traffic cannot
 * grow the heap without bound (default in-memory storage never deletes keys).
 */
@Injectable()
export class BoundedThrottlerStorage implements ThrottlerStorage {
  private readonly entries = new Map<string, Entry>();
  private ops = 0;
  private readonly maxEntries: number;
  private readonly sweepEvery: number;
  private readonly now: () => number;

  constructor(opts: BoundedThrottlerStorageOptions = {}) {
    this.maxEntries = opts.maxEntries ?? 50_000;
    this.sweepEvery = opts.sweepEvery ?? 1_000;
    this.now = opts.now ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.size;
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    _throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const now = this.now();
    let entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key); // re-insert to refresh LRU order
    } else {
      entry = { hits: [], blockedUntil: 0, ttl };
    }
    this.entries.set(key, entry);
    entry.ttl = ttl;

    if (entry.blockedUntil && entry.blockedUntil <= now) {
      entry.blockedUntil = 0;
      entry.hits = [];
    }
    const cutoff = now - ttl;
    while (entry.hits.length > 0 && entry.hits[0] <= cutoff) entry.hits.shift();

    let totalHits = entry.hits.length;
    let isBlocked = entry.blockedUntil > now;
    if (!isBlocked) {
      entry.hits.push(now);
      totalHits = entry.hits.length;
      if (totalHits > limit) {
        entry.blockedUntil = now + blockDuration;
        isBlocked = true;
      }
    }

    this.ops += 1;
    if (this.ops % this.sweepEvery === 0) this.sweep(now);
    else if (this.entries.size > this.maxEntries) this.evictOldest(this.entries.size - this.maxEntries);

    const expiresAt = entry.hits.length > 0 ? entry.hits[0] + ttl : now;
    const timeToExpire = Math.max(0, Math.ceil((expiresAt - now) / 1000));
    const timeToBlockExpire = isBlocked ? Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)) : 0;
    return { totalHits, timeToExpire, isBlocked, timeToBlockExpire };
  }

  /** Remove expired entries, then evict least-recently-used keys above the cap. */
  sweep(now: number = this.now()): void {
    for (const [key, entry] of this.entries) {
      const lastHit = entry.hits[entry.hits.length - 1] ?? 0;
      const blocked = entry.blockedUntil > now;
      if (!blocked && entry.hits.length > 0 && lastHit + entry.ttl <= now) {
        this.entries.delete(key);
      } else if (!blocked && entry.hits.length === 0) {
        this.entries.delete(key);
      }
    }
    this.evictOldest(this.entries.size - this.maxEntries);
  }

  private evictOldest(count: number): void {
    for (let i = 0; i < count && this.entries.size > this.maxEntries; i++) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }
}
