import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

export interface JupiterBuildRequest {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps: number;
  taker: string;
  feeAccount: string;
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
  return {
    inputMint: raw.inputMint,
    outputMint: raw.outputMint,
    inAmount,
    outAmount: raw.outAmount,
    otherAmountThreshold: typeof raw.otherAmountThreshold === "string" ? raw.otherAmountThreshold : raw.outAmount,
    priceImpactPct: raw.priceImpactPct !== undefined && raw.priceImpactPct !== null ? String(raw.priceImpactPct) : null,
    routeLabels,
    calls,
    setupCount: setup.length,
  };
}

@Injectable()
export class JupiterProvider {
  private retryAt = 0;
  constructor(private readonly config: ConfigService) {}

  async build(request: JupiterBuildRequest): Promise<JupiterBuildResult> {
    if (Date.now() < this.retryAt) throw new Error("Swap provider cooling down");
    const key = this.config.get<string>("JUPITER_API_KEY");
    const params = new URLSearchParams({
      inputMint: request.inputMint,
      outputMint: request.outputMint,
      amount: request.amount,
      slippageBps: String(request.slippageBps),
      taker: request.taker,
      feeAccount: request.feeAccount,
      platformFeeBps: String(request.platformFeeBps),
    });
    const res = await fetch(`https://api.jup.ag/swap/v2/build?${params}`, {
      signal: AbortSignal.timeout(8000),
      headers: { ...(key ? { "x-api-key": key } : {}), accept: "application/json" },
    });
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      this.retryAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) : 60) * 1000;
    }
    if (!res.ok) throw new Error(`Swap provider HTTP ${res.status}`);
    return normalizeJupiterBuild(await res.json(), request);
  }
}

export { SOL_MINT };
