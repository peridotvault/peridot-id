import { MockPaymentProvider } from "../../../../../src/integrations/payments/mock-payment-provider";
import {
  PaymentProviderError,
  validatePrivacyDisclosure,
} from "../../../../../src/integrations/payments/payment-provider";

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

describe("MockPaymentProvider privacy disclosure", () => {
  it("returns an explicit local-mock disclosure with documented basis", async () => {
    const provider = new MockPaymentProvider();
    for (const privacyMode of ["public", "basic", "advanced"]) {
      const quote = await provider.quote({ ...request, privacyMode });
      expect(validatePrivacyDisclosure(quote.privacyDisclosure)).toEqual(quote.privacyDisclosure);
      expect(quote.privacyDisclosure.basis).toBe("documented");
      expect(quote.privacyDisclosure.hides.join(" ")).toMatch(/nothing/i);
      expect(quote.privacyDisclosure.leaks.join(" ")).toMatch(/simulated/i);
      expect(quote.privacyDisclosure.leaks.join(" ")).toMatch(/no real funds/i);
      expect(quote.privacyDisclosure.trust.join(" ")).toMatch(/no provider trust/i);
      expect(quote.privacyDisclosure.notes).toMatch(/mock/i);
    }
  });
});

describe("MockPaymentProvider dryQuote (read-only preflight)", () => {
  it("declares supportsDryQuote without reusing simulated", () => {
    const provider = new MockPaymentProvider();
    const caps = provider.capabilities();
    expect(caps.supportsDryQuote).toBe(true);
    expect(caps.simulated).toBe(true);
  });

  it("returns a deterministic preview with quote fee math and no state mutation", async () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const provider = new MockPaymentProvider({ quoteTtlMs: 60_000, now: () => now });
    const quotes = (provider as unknown as { quotes: Map<string, unknown> }).quotes;
    const before = new Map(quotes);

    const first = await provider.dryQuote(request);
    const second = await provider.dryQuote(request);

    expect(first).toEqual(second);
    expect(quotes.size).toBe(0);
    expect(quotes).toEqual(before);
    expect(first).toEqual({
      sourceChain: request.sourceChain,
      sourceAsset: request.sourceAsset,
      sourceAmount: request.amount,
      destinationChain: request.destinationChain,
      destinationAsset: request.destinationAsset,
      // 0.25% ceil fee on 1e15 = 2_500_000_000_000.
      destinationAmount: (1_000_000_000_000_000n - 2_500_000_000_000n).toString(),
      destinationMinAmount: (1_000_000_000_000_000n - 2_500_000_000_000n).toString(),
      feeAsset: request.sourceAsset,
      feeAmount: "2500000000000",
      maxFeeAmount: "2500000000000",
      privacyMode: "public",
      privacyDisclosure: expect.objectContaining({ basis: "documented" }),
      expiresAt: "2026-12-21T00:01:00.000Z",
      routeAvailable: true,
    });
    expect(first).not.toHaveProperty("depositAddress");
    expect(first).not.toHaveProperty("providerRef");
    expect(first).not.toHaveProperty("quoteId");

    // Real quotes still mutate the cache; dryQuote never does.
    await provider.quote(request);
    expect(quotes.size).toBe(1);
    const sizeAfterQuote = quotes.size;
    await provider.dryQuote(request);
    expect(quotes.size).toBe(sizeAfterQuote);
  });

  it("applies the same validation and exact_out fee math as quote", async () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const provider = new MockPaymentProvider({ now: () => now });
    const preview = await provider.dryQuote({
      ...request,
      amount: "1000000",
      amountMode: "exact_out",
    });
    expect(preview.destinationAmount).toBe("1000000");
    expect(preview.destinationMinAmount).toBe("1000000");
    expect(preview.sourceAmount).toBe("1002500");
    expect(preview.feeAmount).toBe("2500");

    await expect(
      provider.dryQuote({ ...request, privacyMode: "secret" as never }),
    ).rejects.toBeInstanceOf(PaymentProviderError);
    await expect(
      provider.dryQuote({ ...request, amount: "0" }),
    ).rejects.toMatchObject({ code: "amount_out_of_bounds" });
    await expect(
      provider.dryQuote({ ...request, recipient: "bad" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    const quotes = (provider as unknown as { quotes: Map<string, unknown> }).quotes;
    expect(quotes.size).toBe(0);
  });
});
