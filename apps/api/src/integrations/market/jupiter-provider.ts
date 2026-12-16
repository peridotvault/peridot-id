import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

export interface JupiterBuildRequest {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps: number;
  taker: string;
  feeAccount?: string;
  platformFeeBps: number;
}

export interface JupiterInstruction {
  programId: string;
  accounts: { pubkey: string; isWritable: boolean; isSigner: boolean }[];
  data: string;
}

export interface NormalizedSwapCall {
  target: string;
  metas: { address: string; writable: boolean; signer: boolean }[];
  data: string;
}

export interface JupiterBuildResult {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct: string | null;
  routeLabels: string[];
  calls: NormalizedSwapCall[];
  /** Address lookup tables the route expects (v0 transaction compression). */
  lookupTables: string[];
  setupCount: number;
}

const SOL_MINT = "So11111111111111111111111111111111111111112";
const ALLOWED_PROGRAMS = new Set([
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "ComputeBudget111111111111111111111111111111",
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
]);
const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function toCall(ix: JupiterInstruction): NormalizedSwapCall {
  if (!ix || typeof ix.programId !== "string" || !PUBKEY_RE.test(ix.programId)) throw new Error("Invalid swap instruction program");
  if (!ALLOWED_PROGRAMS.has(ix.programId)) throw new Error(`Unsupported swap program ${ix.programId}`);
  if (!Array.isArray(ix.accounts) || ix.accounts.length > 64) throw new Error("Invalid swap instruction accounts");
  if (typeof ix.data !== "string" || !/^[A-Za-z0-9+/=_-]+$/.test(ix.data)) throw new Error("Invalid swap instruction data");
  const data = Buffer.from(ix.data, "base64").toString("base64url");
  if (data.length > 13_660) throw new Error("Swap instruction data too large");
  const metas = ix.accounts.map((a) => {
    if (!a || typeof a.pubkey !== "string" || !PUBKEY_RE.test(a.pubkey)) throw new Error("Invalid swap account");
    return { address: a.pubkey, writable: a.isWritable === true, signer: a.isSigner === true };
  });
  return { target: ix.programId, metas, data };
}

/** Validate and normalize a Jupiter /swap/v2/build response into execute_batch calls. */
export function normalizeJupiterBuild(raw: any, request: JupiterBuildRequest): JupiterBuildResult {
  if (!raw || typeof raw !== "object") throw new Error("Invalid swap build");
  if (raw.inputMint !== request.inputMint || raw.outputMint !== request.outputMint) throw new Error("Swap mints mismatch");
  if (typeof raw.outAmount !== "string" || !/^\d+$/.test(raw.outAmount)) throw new Error("Invalid swap outAmount");
  const inAmount = typeof raw.inAmount === "string" && /^\d+$/.test(raw.inAmount) ? raw.inAmount : request.amount;
  if (BigInt(inAmount) !== BigInt(request.amount)) throw new Error("Swap amount mismatch");
  const setup = Array.isArray(raw.setupInstructions) ? raw.setupInstructions : [];
  const cleanup = raw.cleanupInstruction ? [raw.cleanupInstruction] : [];
  const other = Array.isArray(raw.otherInstructions) ? raw.otherInstructions : [];
  if (!raw.swapInstruction) throw new Error("Missing swap instruction");
  // Setup ATA/wrap instructions may be top-level on-chain, but folding them into
  // the batch keeps the swap atomic under one passkey signature.
  const calls = [...setup, raw.swapInstruction, ...other, ...cleanup].map(toCall);
  if (calls.length > 8) throw new Error("Swap needs too many instructions");
  const totalData = calls.reduce((n, c) => n + Buffer.from(c.data, "base64url").length, 0);
  if (totalData > 10_240) throw new Error("Swap data too large");
  const signerMeta = calls.some((c) => c.metas.some((m) => m.signer && m.address === request.taker));
  if (!signerMeta) throw new Error("Swap does not delegate the smart account");
  const routeLabels = Array.isArray(raw.routePlan)
    ? [...new Set<string>(raw.routePlan.map((r: any) => r?.swapInfo?.label).filter((v: unknown): v is string => typeof v === "string"))].slice(0, 8)
    : [];
  const lookupTables =
    raw.addressesByLookupTableAddress && typeof raw.addressesByLookupTableAddress === "object"
      ? Object.keys(raw.addressesByLookupTableAddress).filter((k) => PUBKEY_RE.test(k)).slice(0, 16)
      : [];
  return {
    inputMint: raw.inputMint,
    outputMint: raw.outputMint,
    inAmount,
    outAmount: raw.outAmount,
    otherAmountThreshold: typeof raw.otherAmountThreshold === "string" ? raw.otherAmountThreshold : raw.outAmount,
    priceImpactPct: raw.priceImpactPct !== undefined && raw.priceImpactPct !== null ? String(raw.priceImpactPct) : null,
    routeLabels,
    calls,
    lookupTables,
    setupCount: setup.length,
  };
}

const BUILD_CACHE_MS = 8_000;
const BUILD_CACHE_MAX = 200;

@Injectable()
export class JupiterProvider {
  private retryAt = 0;
  private readonly cache = new Map<string, { at: number; value: JupiterBuildResult }>();
  private readonly inflight = new Map<string, Promise<JupiterBuildResult>>();
  constructor(private readonly config: ConfigService) {}

  async build(request: JupiterBuildRequest): Promise<JupiterBuildResult> {
    const key = JSON.stringify([
      request.inputMint,
      request.outputMint,
      request.amount,
      request.slippageBps,
      request.taker,
      request.feeAccount ?? "",
      request.platformFeeBps,
    ]);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < BUILD_CACHE_MS) return hit.value;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const task = this.buildUncached(request)
      .then((value) => {
        const now = Date.now();
        this.cache.set(key, { at: now, value });
        if (this.cache.size > BUILD_CACHE_MAX) {
          for (const [k, v] of this.cache) if (now - v.at >= BUILD_CACHE_MS) this.cache.delete(k);
          while (this.cache.size > BUILD_CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
        }
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private async buildUncached(request: JupiterBuildRequest): Promise<JupiterBuildResult> {
    const key = this.config.get<string>("JUPITER_API_KEY");
    const baseParams = new URLSearchParams({
      inputMint: request.inputMint,
      outputMint: request.outputMint,
      amount: request.amount,
      slippageBps: String(request.slippageBps),
      taker: request.taker,
    });
    if (request.platformFeeBps > 0 && request.feeAccount) {
      baseParams.set("feeAccount", request.feeAccount);
      baseParams.set("platformFeeBps", String(request.platformFeeBps));
    }
    const host = key ? "https://api.jup.ag" : "https://lite-api.jup.ag";
    let lastError: Error | null = null;
    // Smart-account execute caps: 64 metas per call, 8 calls. Ask Jupiter for
    // progressively simpler routes if a route exceeds them.
    for (const maxAccounts of [40, 24]) {
      const now = Date.now();
      if (now < this.retryAt) {
        const secs = Math.max(1, Math.ceil((this.retryAt - now) / 1000));
        throw new Error(`Swap provider rate-limited (${secs}s)`);
      }
      const params = new URLSearchParams(baseParams);
      params.set("maxAccounts", String(maxAccounts));
      let res: Response;
      try {
        res = await fetch(`${host}/swap/v2/build?${params}`, {
          signal: AbortSignal.timeout(8000),
          headers: { ...(key ? { "x-api-key": key } : {}), accept: "application/json" },
        });
      } catch (e) {
        lastError = e instanceof Error ? e : new Error("Swap provider unavailable");
        continue;
      }
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const reset = Number(res.headers.get("x-ratelimit-reset"));
        let seconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 0;
        if (!seconds && Number.isFinite(reset) && reset > 0) {
          const resetMs = reset > 1e12 ? reset : reset * 1000;
          seconds = Math.max(1, Math.ceil((resetMs - Date.now()) / 1000));
        }
        if (!seconds) seconds = 5;
        seconds = Math.max(1, Math.min(60, Math.round(seconds)));
        this.retryAt = Date.now() + seconds * 1000;
        throw new Error(`Swap provider rate-limited (${seconds}s)`);
      }
      if (!res.ok) {
        lastError = new Error(`Swap provider HTTP ${res.status}`);
        continue;
      }
      try {
        return normalizeJupiterBuild(await res.json(), request);
      } catch (e) {
        lastError = e instanceof Error ? e : new Error("Invalid swap build");
      }
    }
    throw lastError ?? new Error("Swap provider unavailable");
  }
}

export { SOL_MINT };
