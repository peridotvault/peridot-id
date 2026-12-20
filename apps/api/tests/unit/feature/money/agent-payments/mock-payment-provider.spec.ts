import { MockPaymentProvider } from "../../../../../src/integrations/payments/mock-payment-provider";

const request = {
  sourceChain: "eip155:56",
  sourceAsset: "eip155:56/slip44:60",
  destinationChain: "eip155:56",
  destinationAsset: "eip155:56/slip44:60",
  amount: "1000000000000000",
  amountMode: "exact_in" as const,
  sourceAddress: "0x" + "33".repeat(20),
  refundAddress: "0x" + "11".repeat(20),
  recipient: "0x" + "22".repeat(20),
  privacyMode: "public",
};

describe("MockPaymentProvider quote cache (L1)", () => {
  it("evicts expired quotes on insert and has no dead provider-ref map", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-12-21T00:00:00Z"));
      const provider = new MockPaymentProvider({ quoteTtlMs: 1_000 });
      expect("quotesByProviderRef" in provider).toBe(false);
      const first = await provider.quote(request);
      const quotes = (provider as unknown as { quotes: Map<string, unknown> }).quotes;
      expect(quotes.has(first.quoteId)).toBe(true);
      jest.advanceTimersByTime(2_000);
      const second = await provider.quote(request);
      expect(quotes.has(first.quoteId)).toBe(false);
      expect(quotes.has(second.quoteId)).toBe(true);
      expect(quotes.size).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
