import type { ExternalSwapCall } from "@peridotvault/pid-solana";

export const EVM_NATIVE_TOKEN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
/** KyberSwap EVM chains exposed by the wallet swap screen. */
export const SUPPORTED_EVM_SWAP_REFERENCES: ReadonlySet<string> = new Set(["1", "56", "8453", "42161", "137", "10"]);

export interface EvmSwapQuote {
  chainReference: string;
  /** Swap aggregator that produced the route. */
  provider: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string;
  minOut: string;
  slippageBps: number;
  feeBps: number;
  feeAmount: string;
  feeToken: string;
  feeReceiver: string;
  routeLabels: string[];
  routerAddress: string;
  data: string;
  transactionValue: string;
  gas: string;
  owner: string;
  deadline: number;
}

export interface SwapBrand {
  key: string;
  label: string;
  /** Bundled logo path under /swap; omitted for unknown labels. */
  logo?: string;
}

const SWAP_BRANDS: Readonly<Record<string, SwapBrand>> = {
  kyberswap: { key: "kyberswap", label: "KyberSwap", logo: "/swap/kyberswap.jpg" },
  jupiter: { key: "jupiter", label: "Jupiter", logo: "/swap/jupiter.png" },
  pancakeswap: { key: "pancakeswap", label: "PancakeSwap", logo: "/swap/pancakeswap.png" },
  uniswap: { key: "uniswap", label: "Uniswap", logo: "/swap/uniswap.png" },
  raydium: { key: "raydium", label: "Raydium", logo: "/swap/raydium.jpg" },
  nearintents: { key: "nearintents", label: "NEAR Intents" },
  mock: { key: "mock", label: "Mock (simulated)" },
};

const ROUTE_MATCHERS: ReadonlyArray<{ key: string; test: RegExp }> = [
  { key: "pancakeswap", test: /pancake/i },
  { key: "uniswap", test: /uniswap/i },
  { key: "kyberswap", test: /kyber/i },
  { key: "jupiter", test: /jupiter/i },
  { key: "raydium", test: /raydium/i },
];

/** Provider brand for the quote card (KyberSwap / Jupiter / ...). */
export function swapProviderBrand(provider: string | null | undefined): SwapBrand {
  const raw = (provider ?? "").trim();
  const key = raw.toLowerCase().replace(/[_\s-]/g, "");
  return SWAP_BRANDS[key] ?? { key, label: raw || "Unknown provider" };
}

/** Human-readable swap aggregator name for review UI. */
export function swapProviderLabel(provider: string | null | undefined): string {
  return swapProviderBrand(provider).label;
}

/** Map raw Kyber/Jupiter route labels to branded DEX entries, deduped by DEX. */
export function swapRouteBrands(labels: readonly string[] | null | undefined): SwapBrand[] {
  const out: SwapBrand[] = [];
  const seen = new Set<string>();
  for (const raw of labels ?? []) {
    const label = String(raw ?? "").trim();
    if (!label) continue;
    const matched = ROUTE_MATCHERS.find((m) => m.test.test(label));
    const brand: SwapBrand = matched
      ? SWAP_BRANDS[matched.key]
      : { key: label.toLowerCase(), label };
    if (seen.has(brand.key)) continue;
    seen.add(brand.key);
    out.push(brand);
    if (out.length >= 6) break;
  }
  return out;
}

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export interface SwapQuote {
  quoteId: string;
  /** Swap aggregator that produced the route. */
  provider: string;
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


export async function requestEvmSwapQuote(
  client: PostClient,
  input: {
    chainReference: string;
    tokenIn: string;
    tokenOut: string;
    amountIn: string;
    slippageBps?: number;
    owner: string;
  },
): Promise<EvmSwapQuote> {
  const res = await client.post<EvmSwapQuote>("/v1/wallet/swap/evm/quote", input);
  if (!res.ok || "message" in res.data || !("routerAddress" in res.data)) {
    const data = res.data as { message?: string | string[] };
    const msg = data.message ?? "Swap quote unavailable";
    throw new Error(Array.isArray(msg) ? msg.join(" ") : msg);
  }
  const quote = res.data as EvmSwapQuote;
  if (
    quote.chainReference !== input.chainReference
    || quote.tokenIn.toLowerCase() !== input.tokenIn.toLowerCase()
    || quote.tokenOut.toLowerCase() !== input.tokenOut.toLowerCase()
    || quote.owner.toLowerCase() !== input.owner.toLowerCase()
  ) {
    throw new Error("Swap quote mismatch — refresh and try again");
  }
  return quote;
}
