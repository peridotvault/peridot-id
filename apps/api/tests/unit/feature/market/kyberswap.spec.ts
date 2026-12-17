import { KyberSwapProvider, KyberSwapError, NATIVE_EVM } from "../../../../src/integrations/market/kyberswap-provider";

const TOKEN = "0x55d398326f99059ff775485246999027b3197955";
const FEER = "0x00000000000000000000000000000000000000fe";
const ROUTER = "0x6131b5fae19ea4f9d964eac0408e4408b66337b5";

const routeSummary = {
  tokenIn: TOKEN, tokenOut: NATIVE_EVM, amountIn: "1000000", amountOut: "2000",
  gas: "123", routerAddress: ROUTER, route: [[{ exchange: "pancake-v3" }]],
  extraFee: { feeAmount: ["50"], chargeFeeBy: "currency_in", isInBps: true, feeReceiver: FEER },
};

test("Kyber provider quotes with fee params and validates the applied fee/build", async () => {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    urls.push(String(url));
    if (String(url).includes("/routes?")) {
      return { ok: true, status: 200, json: async () => ({ code: 0, message: "ok", data: { routeSummary, routerAddress: ROUTER } }) } as any;
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    expect(body.routeSummary).toEqual(routeSummary);
    expect(body.slippageTolerance).toBe(100);
    return {
      ok: true, status: 200,
      json: async () => ({ code: 0, message: "ok", data: { routerAddress: ROUTER, data: "0xdeadbeef", transactionValue: "0", amountIn: "1000000", amountOut: "2000", gas: "123" } }),
    } as any;
  }) as any;
  try {
    const provider = new KyberSwapProvider();
    const quote = await provider.quote({ chainSlug: "bsc", tokenIn: TOKEN, tokenOut: NATIVE_EVM, amountIn: "1000000", feeBps: 50, feeReceiver: FEER });
    expect(quote).toMatchObject({ routerAddress: ROUTER, amountOut: "2000", routeLabels: ["pancake-v3"] });
    expect(urls[0]).toContain("https://aggregator-api.kyberswap.com/bsc/api/v1/routes?");
    expect(urls[0]).toContain("feeAmount=50");
    expect(urls[0]).toContain(`feeReceiver=${FEER}`);
    const built = await provider.build({ chainSlug: "bsc", routeSummary, slippageBps: 100, sender: "0x00000000000000000000000000000000000000ab", recipient: "0x00000000000000000000000000000000000000ab", deadline: 1 });
    expect(built).toEqual({ routerAddress: ROUTER, data: "0xdeadbeef", transactionValue: "0", amountIn: "1000000", amountOut: "2000", gas: "123" });
  } finally { globalThis.fetch = original; }
});

test("Kyber provider refuses a quote whose fee was not applied and maps HTTP errors", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: { routeSummary: { ...routeSummary, extraFee: {} }, routerAddress: ROUTER } }) })) as any;
    const provider = new KyberSwapProvider();
    await expect(provider.quote({ chainSlug: "bsc", tokenIn: TOKEN, tokenOut: NATIVE_EVM, amountIn: "1000000", feeBps: 50, feeReceiver: FEER })).rejects.toThrow(/fee/);
    globalThis.fetch = (async () => ({ ok: false, status: 400, json: async () => ({ code: 4008, message: "route not found" }) })) as any;
    await expect(provider.quote({ chainSlug: "bsc", tokenIn: TOKEN, tokenOut: NATIVE_EVM, amountIn: "1000000", feeBps: 50, feeReceiver: FEER })).rejects.toBeInstanceOf(KyberSwapError);
  } finally { globalThis.fetch = original; }
});
