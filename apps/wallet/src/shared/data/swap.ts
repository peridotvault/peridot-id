import type { ExternalSwapCall } from "@peridotvault/pid-solana";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export interface SwapQuote {
  quoteId: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  minOut: string;
  slippageBps: number;
  priceImpactPct: string | null;
  routeLabels: string[];
  lookupTables?: string[];
  feeBps: number;
  feeMint: string;
  feeAmount: string;
  feeAccount: string;
  taker: string;
  calls: ExternalSwapCall[];
  expiresAt: number;
}

interface PostClient {
  post<T>(path: string, body?: unknown): Promise<{ ok: boolean; data: T | { message?: string | string[] } }>;
}

export async function requestSwapQuote(
  client: PostClient,
  input: {
    inputMint: string;
    outputMint: string;
    amount: string;
    slippageBps?: number;
    /** Linked Solana wallet address when swapping from an external wallet. */
    owner?: string;
  },
): Promise<SwapQuote> {
  const res = await client.post<SwapQuote>("/v1/wallet/swap/quote", input);
  if (!res.ok || "message" in res.data || !("quoteId" in res.data)) {
    const data = res.data as { message?: string | string[] };
    const msg = data.message ?? "Swap quote unavailable";
    throw new Error(Array.isArray(msg) ? msg.join(" ") : msg);
  }
  const quote = res.data as SwapQuote;
  if (quote.inputMint !== input.inputMint || quote.outputMint !== input.outputMint) {
    throw new Error("Swap quote mint mismatch — refresh and try again");
  }
  return quote;
}
