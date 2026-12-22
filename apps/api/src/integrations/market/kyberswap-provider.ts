// KyberSwap Aggregator API (EVM multi-chain DEX router): quote + build.
// Server-side only. Chain slugs cover the EVM chains we expose in the wallet.
import { Injectable } from "@nestjs/common";

export const NATIVE_EVM = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const KYBER_BASE = "https://aggregator-api.kyberswap.com";

export const KYBER_CHAIN_SLUGS: Readonly<Record<string, string>> = Object.freeze({
  "1": "ethereum",
  "56": "bsc",
  "8453": "base",
  "42161": "arbitrum",
  "137": "polygon",
  "10": "optimism",
});

export function kyberChainSlug(reference: string): string | null {
  return KYBER_CHAIN_SLUGS[reference] ?? null;
}

export function normalizeEvmSwapToken(value: string): string {
  const clean = value.trim().toLowerCase();
  if (clean === NATIVE_EVM) return clean;
  if (!EVM_ADDRESS.test(clean)) throw new Error("Invalid EVM token address");
  return clean;
}

export interface KyberQuoteInput {
  chainSlug: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  feeBps: number;
  feeReceiver: string;
}

export interface KyberQuoteResult {
  routeSummary: Record<string, unknown>;
  routerAddress: string;
  amountIn: string;
  amountOut: string;
  tokenIn: string;
  tokenOut: string;
  routeLabels: string[];
  gas: string;
}

export interface KyberBuildInput {
  chainSlug: string;
  routeSummary: Record<string, unknown>;
  slippageBps: number;
  sender: string;
  recipient: string;
  deadline: number;
}

export interface KyberBuildResult {
  routerAddress: string;
  data: string;
  transactionValue: string;
  amountIn: string;
  amountOut: string;
  gas: string;
}

export class KyberSwapError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: number) {
    super(message);
    this.name = "KyberSwapError";
  }
}

function routeLabels(route: unknown): string[] {
  const labels = new Set<string>();
  const walk = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (Array.isArray(row)) walk(row);
      else if (row && typeof row === "object") {
        const exchange = (row as { exchange?: unknown }).exchange;
        if (typeof exchange === "string" && exchange.trim() && labels.size < 8) labels.add(exchange.trim());
      }
    }
  };
  walk(route);
  return [...labels];
}

@Injectable()
export class KyberSwapProvider {
  private async request(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), ...init });
    const json = (await res.json().catch(() => null)) as {
      code?: unknown;
      message?: unknown;
      data?: unknown;
    } | null;
    if (!res.ok) {
      throw new KyberSwapError(
        `Kyber HTTP ${res.status}${typeof json?.message === "string" ? `: ${json.message}` : ""}`,
        res.status,
        typeof json?.code === "number" ? json.code : undefined,
      );
    }
    if (!json || json.code !== 0 || !json.data || typeof json.data !== "object") {
      throw new KyberSwapError(
        `Kyber quote failed: ${typeof json?.message === "string" ? json.message : "unknown"}`,
        500,
        typeof json?.code === "number" ? json.code : undefined,
      );
    }
    return json.data as Record<string, unknown>;
  }

  async quote(input: KyberQuoteInput): Promise<KyberQuoteResult> {
    const slug = KYBER_CHAIN_SLUGS[input.chainSlug] ?? input.chainSlug;
    if (!Object.values(KYBER_CHAIN_SLUGS).includes(slug)) throw new Error("Unsupported EVM chain");
    const tokenIn = normalizeEvmSwapToken(input.tokenIn);
    const tokenOut = normalizeEvmSwapToken(input.tokenOut);
    if (tokenIn === tokenOut) throw new Error("Choose a different receiving token");
    const params = new URLSearchParams({
      tokenIn,
      tokenOut,
      amountIn: input.amountIn,
    });
    if (input.feeBps > 0) {
      params.set("feeAmount", String(input.feeBps));
      params.set("chargeFeeBy", "currency_in");
      params.set("isInBps", "true");
      params.set("feeReceiver", normalizeEvmSwapToken(input.feeReceiver));
    }
    const data = await this.request(`${KYBER_BASE}/${slug}/api/v1/routes?${params.toString()}`, {
      headers: { accept: "application/json", "x-client-id": "peridot-id" },
    });
    const summary = data.routeSummary as Record<string, unknown> | undefined;
    const routerAddress = data.routerAddress;
    if (!summary || typeof summary !== "object") throw new Error("Invalid Kyber route summary");
    if (typeof routerAddress !== "string" || !EVM_ADDRESS.test(routerAddress)) throw new Error("Invalid Kyber router address");
    if (normalizeEvmSwapToken(String(summary.tokenIn ?? "")) !== tokenIn) throw new Error("Kyber quote token mismatch");
    if (normalizeEvmSwapToken(String(summary.tokenOut ?? "")) !== tokenOut) throw new Error("Kyber quote token mismatch");
    if (!/^\d+$/.test(String(summary.amountIn ?? "")) || String(summary.amountIn) !== input.amountIn) {
      throw new Error("Kyber quote amount mismatch");
    }
    if (!/^\d+$/.test(String(summary.amountOut ?? "")) || BigInt(String(summary.amountOut)) <= 0n) {
      throw new Error("Invalid Kyber output amount");
    }
    if (input.feeBps > 0) {
      const extra = summary.extraFee as {
        feeAmount?: unknown;
        feeReceiver?: unknown;
        chargeFeeBy?: unknown;
        isInBps?: unknown;
      } | undefined;
      // Kyber returns feeAmount as a string ("50") on /routes; accept the
      // historical array shape too so both API shapes validate the same.
      const feeAmounts = Array.isArray(extra?.feeAmount)
        ? extra.feeAmount.map(String)
        : typeof extra?.feeAmount === "string"
          ? [extra.feeAmount]
          : [];
      if (
        !extra
        || String(extra.feeReceiver ?? "").toLowerCase() !== normalizeEvmSwapToken(input.feeReceiver)
        || String(extra.chargeFeeBy ?? "") !== "currency_in"
        || extra.isInBps !== true
        || !feeAmounts.includes(String(input.feeBps))
      ) {
        throw new Error("Swap provider did not apply the platform fee");
      }
    }
    return {
      routeSummary: summary,
      routerAddress: routerAddress.toLowerCase(),
      amountIn: String(summary.amountIn),
      amountOut: String(summary.amountOut),
      tokenIn,
      tokenOut,
      routeLabels: routeLabels(summary.route),
      gas: typeof summary.gas === "string" ? summary.gas : "0",
    };
  }

  async build(input: KyberBuildInput): Promise<KyberBuildResult> {
    const quoteRouter = String(input.routeSummary.routerAddress ?? "").toLowerCase();
    const data = await this.request(`${KYBER_BASE}/${input.chainSlug}/api/v1/route/build`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-client-id": "peridot-id",
      },
      body: JSON.stringify({
        routeSummary: input.routeSummary,
        slippageTolerance: input.slippageBps,
        sender: input.sender,
        recipient: input.recipient,
        deadline: input.deadline,
        source: "peridot-id",
        skipSimulateTx: true,
      }),
    });
    const routerAddress = data.routerAddress;
    const hash = data.data;
    const transactionValue = data.transactionValue;
    if (typeof routerAddress !== "string" || !EVM_ADDRESS.test(routerAddress)) throw new Error("Invalid Kyber build router");
    if (quoteRouter && routerAddress.toLowerCase() !== quoteRouter) throw new Error("Kyber build router mismatch");
    if (typeof hash !== "string" || !/^0x[0-9a-fA-F]+$/.test(hash) || hash.length <= 2) throw new Error("Invalid Kyber calldata");
    if (typeof transactionValue !== "string" || !/^\d+$/.test(transactionValue)) throw new Error("Invalid Kyber tx value");
    const amountIn = typeof data.amountIn === "string" && /^\d+$/.test(data.amountIn) ? data.amountIn : String(input.routeSummary.amountIn ?? "");
    if (!/^\d+$/.test(amountIn) || amountIn !== String(input.routeSummary.amountIn ?? "")) {
      throw new Error("Kyber build input amount mismatch");
    }
    const amountOut = typeof data.amountOut === "string" && /^\d+$/.test(data.amountOut) ? data.amountOut : String(input.routeSummary.amountOut ?? "");
    if (BigInt(amountOut) <= 0n) throw new Error("Invalid Kyber build output amount");
    return {
      routerAddress: routerAddress.toLowerCase(),
      data: hash,
      transactionValue,
      amountIn,
      amountOut,
      gas: typeof data.gas === "string" ? data.gas : "0",
    };
  }
}
