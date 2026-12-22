import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import {
  DEFAULT_NEAR_INTENTS_ASSET_MAP,
  NEAR_INTENTS_ENV_KEYS,
  readNearIntentsConfig,
  type NearIntentsConfig,
} from "../../../../../src/integrations/payments/near-intents-config";
import { NearIntentsPaymentProvider } from "../../../../../src/integrations/payments/near-intents-provider";
import type { NearIntentsFetch } from "../../../../../src/integrations/payments/near-intents-client";
import {
  PaymentProviderError,
  PAYMENT_PROVIDER,
  validatePrivacyDisclosure,
  type PaymentQuoteRequest,
} from "../../../../../src/integrations/payments/payment-provider";
import { MockPaymentProvider } from "../../../../../src/integrations/payments/mock-payment-provider";
import {
  PAYMENT_PROVIDER_MODE_KEY,
  PaymentsIntegrationModule,
  selectPaymentProvider,
} from "../../../../../src/integrations/payments/payments-integration.module";
import {
  providerQuoteFromView,
  quoteViewFromProvider,
} from "../../../../../src/modules/money/services/agent-payments/agent-payments.helpers";

const NOW = new Date("2026-12-21T00:00:00Z");
const API_KEY = "test-api-key-SECRET-do-not-leak";
const JWT = "test-jwt-SECRET-do-not-leak";
const REFUND = `0x${"11".repeat(20)}`;
const RECIPIENT = `0x${"22".repeat(20)}`;
const DEPOSIT = `0x${"33".repeat(20)}`;
const ORIGIN_TX = `0x${"aa".repeat(32)}`;
const DEST_TX = `0x${"bb".repeat(32)}`;
const BSC_USDC = "eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
const BASE_USDC = "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PROVIDER_BSC_USDC = "nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near";
const PROVIDER_BASE_USDC = "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near";
const ONE_USDC_BSC = "1000000000000000000";

const baseRequest: PaymentQuoteRequest = {
  sourceChain: "eip155:56",
  sourceAsset: BSC_USDC,
  sourceAddress: REFUND,
  destinationChain: "eip155:8453",
  destinationAsset: BASE_USDC,
  recipient: RECIPIENT,
  amount: ONE_USDC_BSC,
  amountMode: "exact_in",
  privacyMode: "basic",
  refundAddress: REFUND,
};

function makeConfig(overrides: Partial<NearIntentsConfig> = {}): NearIntentsConfig {
  return {
    apiBase: "https://1click.test",
    apiKey: API_KEY,
    jwt: null,
    assetMap: { ...DEFAULT_NEAR_INTENTS_ASSET_MAP },
    assets: Object.keys(DEFAULT_NEAR_INTENTS_ASSET_MAP),
    chains: ["eip155:56", "eip155:8453"],
    privacyModes: ["basic"],
    minAmount: "1",
    maxAmount: "1000000000000000000000000",
    quoteTtlMs: 300_000,
    slippageBps: 100,
    timeoutMs: 5_000,
    maxRetries: 0,
    retryBackoffMs: 0,
    maxResponseBytes: 65_536,
    ...overrides,
  };
}

function makeProvider(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
  configOverrides: Partial<NearIntentsConfig> = {},
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: NearIntentsFetch = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  const sleep = jest.fn(async (_ms: number) => undefined);
  const provider = new NearIntentsPaymentProvider(makeConfig(configOverrides), {
    fetchImpl,
    sleep,
    now: () => new Date(NOW),
  });
  return { provider, calls, sleep };
}

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

function header(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

function quoteEcho(overrides: Record<string, unknown> = {}) {
  return {
    dry: false,
    swapType: "EXACT_INPUT",
    slippageTolerance: 100,
    originAsset: PROVIDER_BSC_USDC,
    depositType: "ORIGIN_CHAIN",
    destinationAsset: PROVIDER_BASE_USDC,
    amount: ONE_USDC_BSC,
    refundTo: REFUND,
    refundType: "ORIGIN_CHAIN",
    recipient: RECIPIENT,
    recipientType: "DESTINATION_CHAIN",
    deadline: "2026-12-21T00:05:00Z",
    confidentiality: "basic",
    ...overrides,
  };
}

function quotePayload(overrides: {
  correlationId?: string;
  quoteRequest?: Record<string, unknown>;
  quote?: Record<string, unknown>;
} = {}) {
  return {
    correlationId: overrides.correlationId ?? "corr-1",
    timestamp: "2026-12-21T00:00:00Z",
    signature: "provider-quote-signature",
    quoteRequest: quoteEcho(overrides.quoteRequest),
    quote: {
      depositAddress: DEPOSIT,
      amountIn: ONE_USDC_BSC,
      amountInFormatted: "1",
      amountInUsd: "1",
      minAmountIn: "995000000000000000",
      amountOut: "990000",
      amountOutFormatted: "0.99",
      amountOutUsd: "0.99",
      minAmountOut: "985000",
      deadline: "2026-12-21T00:04:00Z",
      timeEstimate: 120,
      withdrawFee: "1000",
      ...overrides.quote,
    },
  };
}

function statusPayload(overrides: {
  status?: string;
  correlationId?: string;
  depositAddress?: string;
  quoteCorrelationId?: string;
  swapDetails?: Record<string, unknown>;
  omitSwapDetails?: boolean;
} = {}) {
  const base: Record<string, unknown> = {
    correlationId: overrides.correlationId ?? "corr-1",
    updatedAt: "2026-12-21T00:01:00Z",
    status: overrides.status ?? "SUCCESS",
    quoteResponse: {
      correlationId: overrides.quoteCorrelationId ?? "corr-1",
      timestamp: "2026-12-21T00:00:00Z",
      signature: "sig",
      quoteRequest: quoteEcho(),
      quote: { depositAddress: overrides.depositAddress ?? DEPOSIT },
    },
    swapDetails: {
      intentHashes: ["intent-hash-0001"],
      nearTxHashes: ["near-tx-hash-001"],
      originChainTxHashes: [{ hash: ORIGIN_TX, explorerUrl: "https://bscscan.test/tx" }],
      destinationChainTxHashes: [{ hash: DEST_TX, explorerUrl: "https://basescan.test/tx" }],
      ...overrides.swapDetails,
    },
  };
  if (overrides.omitSwapDetails) delete base.swapDetails;
  return base;
}

const statusRequest = {
  providerRef: "corr-1",
  quoteId: "corr-1",
  depositAddress: DEPOSIT,
  chainTxHash: null,
  sourceChain: "eip155:56",
  sourceAsset: BSC_USDC,
  destinationChain: "eip155:8453",
  destinationAsset: BASE_USDC,
};

async function expectProviderError(promise: Promise<unknown>, code: string, retryable?: boolean) {
  try {
    await promise;
    throw new Error("expected PaymentProviderError");
  } catch (err) {
    expect(err).toBeInstanceOf(PaymentProviderError);
    const providerError = err as PaymentProviderError;
    expect(providerError.code).toBe(code);
    if (retryable !== undefined) expect(providerError.retryable).toBe(retryable);
    return providerError;
  }
}

describe("NearIntentsPaymentProvider", () => {
  describe("capabilities", () => {
    it("reports a live-capable, allowlist-scoped adapter", async () => {
      const { provider } = makeProvider(() => jsonResponse({}), {
        assets: [BSC_USDC, BASE_USDC],
        privacyModes: ["basic", "advanced"],
        minAmount: "10",
        maxAmount: "999",
        quoteTtlMs: 60_000,
      });
      const caps = await provider.capabilities();
      expect(caps).toEqual({
        name: "near_intents",
        version: "1.0.0",
        simulated: false,
        supportsDryQuote: true,
        chains: ["eip155:56", "eip155:8453"],
        assets: [BSC_USDC, BASE_USDC],
        privacyModes: ["basic", "advanced"],
        minAmount: "10",
        maxAmount: "999",
        quoteTtlMs: 60_000,
      });
      // Copies, not provider-internal arrays.
      caps.assets.push("mutated");
      expect((await provider.capabilities()).assets).toEqual([BSC_USDC, BASE_USDC]);
    });
  });

  describe("quote request + response mapping", () => {
    it("maps exact_in ORIGIN_CHAIN quote request/response with exact base units", async () => {
      const { provider, calls } = makeProvider(() => jsonResponse(quotePayload()));
      const quote = await provider.quote(baseRequest);

      expect(calls).toHaveLength(1);
      const call = calls[0];
      expect(call.url).toBe("https://1click.test/v0/quote");
      expect(call.init.method).toBe("POST");
      expect(call.init.redirect).toBe("error");
      expect(call.init.signal).toBeDefined();
      expect(header(call.init, "x-api-key")).toBe(API_KEY);
      expect(header(call.init, "content-type")).toBe("application/json");
      const body = JSON.parse(String(call.init.body));
      expect(body).toEqual({
        dry: false,
        swapType: "EXACT_INPUT",
        slippageTolerance: 100,
        originAsset: PROVIDER_BSC_USDC,
        depositType: "ORIGIN_CHAIN",
        destinationAsset: PROVIDER_BASE_USDC,
        amount: ONE_USDC_BSC,
        refundTo: REFUND,
        refundType: "ORIGIN_CHAIN",
        recipient: RECIPIENT,
        recipientType: "DESTINATION_CHAIN",
        deadline: "2026-12-21T00:05:00.000Z",
        confidentiality: "basic",
      });

      expect(quote).toEqual({
        providerRef: "corr-1",
        quoteId: "corr-1",
        quoteVersion: "1",
        sourceChain: "eip155:56",
        sourceAsset: BSC_USDC,
        sourceAmount: ONE_USDC_BSC,
        destinationChain: "eip155:8453",
        destinationAsset: BASE_USDC,
        destinationAmount: "990000",
        destinationMinAmount: "985000",
        feeAsset: BASE_USDC,
        feeAmount: "1000",
        maxFeeAmount: "1000",
        depositAddress: DEPOSIT,
        refundAddress: REFUND,
        privacyMode: "basic",
        // Provider deadline (00:04) is earlier than server TTL (00:05).
        expiresAt: new Date("2026-12-21T00:04:00Z"),
        privacyDisclosure: expect.objectContaining({ basis: "documented" }),
      });
    });

    it("returns a valid conservative disclosure for every privacy mode", async () => {
      const modes = ["public", "basic", "advanced"] as const;
      for (const mode of modes) {
        const { provider } = makeProvider(
          () => jsonResponse(quotePayload({ quoteRequest: { confidentiality: mode } })),
          { privacyModes: [...modes] },
        );
        const quote = await provider.quote({ ...baseRequest, privacyMode: mode });
        const disclosure = validatePrivacyDisclosure(quote.privacyDisclosure);
        expect(disclosure).toEqual(quote.privacyDisclosure);
        expect(disclosure?.basis).toBe("documented");
        const text = JSON.stringify(disclosure).toLowerCase();
        for (const banned of ["anonymous", "unlinkable", "untraceable", "fully private"]) {
          expect(text).not.toContain(banned);
        }
        if (mode === "public") {
          expect(quote.privacyDisclosure.hides[0]).toMatch(/nothing/i);
        } else {
          expect(JSON.stringify(quote.privacyDisclosure.hides)).toContain(mode);
          expect(quote.privacyDisclosure.hides.join(" ")).toMatch(/requested/i);
        }
        expect(quote.privacyDisclosure.leaks.join(" ")).toMatch(/deposit/i);
        expect(quote.privacyDisclosure.leaks.join(" ")).toMatch(/recipient/i);
        expect(quote.privacyDisclosure.trust.length).toBeGreaterThan(0);
      }
    });

    it("supports legacy JWT auth and public confidentiality explicitly", async () => {
      const { provider, calls } = makeProvider(
        () =>
          jsonResponse(
            quotePayload({
              quoteRequest: { confidentiality: "public" },
            }),
          ),
        { apiKey: null, jwt: JWT, privacyModes: ["public"] },
      );
      await provider.quote({ ...baseRequest, privacyMode: "public" });
      expect(header(calls[0].init, "authorization")).toBe(`Bearer ${JWT}`);
      expect(header(calls[0].init, "x-api-key")).toBeNull();
      const body = JSON.parse(String(calls[0].init.body));
      expect(body.confidentiality).toBe("public");
    });

    it("maps exact_out, freezing the input debit cap and guaranteeing the output minimum", async () => {
      const { provider, calls } = makeProvider(() =>
        jsonResponse(
          quotePayload({
            quoteRequest: {
              swapType: "EXACT_OUTPUT",
              amount: "1000000",
            },
            quote: {
              amountIn: "1010000000000000000",
              minAmountIn: "1000000000000000000",
              amountOut: "1000000",
              minAmountOut: "1000000",
            },
          }),
        ),
      );
      const quote = await provider.quote({
        ...baseRequest,
        amount: "1000000",
        amountMode: "exact_out",
      });
      const body = JSON.parse(String(calls[0].init.body));
      expect(body.swapType).toBe("EXACT_OUTPUT");
      expect(body.amount).toBe("1000000");
      // Source debit cap is amountIn (includes slippage buffer); destination is fixed.
      expect(quote.sourceAmount).toBe("1010000000000000000");
      expect(quote.destinationAmount).toBe("1000000");
      expect(quote.destinationMinAmount).toBe("1000000");
    });

    it("rejects an exact_out quote whose minimum output does not guarantee the requested amount", async () => {
      const { provider } = makeProvider(() =>
        jsonResponse(
          quotePayload({
            quoteRequest: { swapType: "EXACT_OUTPUT", amount: "1000000" },
            quote: { amountOut: "1000000", minAmountOut: "999999" },
          }),
        ),
      );
      await expectProviderError(
        provider.quote({ ...baseRequest, amount: "1000000", amountMode: "exact_out" }),
        "quote_minimum_not_guaranteed",
        false,
      );
    });

    it("clamps provider deadline to the server quote TTL and rejects past deadlines", async () => {
      const later = makeProvider(() =>
        jsonResponse(quotePayload({ quote: { deadline: "2026-12-21T00:30:00Z" } })),
      );
      const quote = await later.provider.quote(baseRequest);
      expect(quote.expiresAt).toEqual(new Date("2026-12-21T00:05:00Z"));

      const past = makeProvider(() =>
        jsonResponse(quotePayload({ quote: { deadline: "2026-12-20T23:59:00Z" } })),
      );
      await expectProviderError(past.provider.quote(baseRequest), "quote_expired", false);
    });

    it("returns 0 fee with source asset when provider exposes no fee fields", async () => {
      const { provider } = makeProvider(() =>
        jsonResponse(
          quotePayload({ quote: { withdrawFee: undefined, refundFee: undefined } }),
        ),
      );
      const quote = await provider.quote(baseRequest);
      expect(quote.feeAsset).toBe(BSC_USDC);
      expect(quote.feeAmount).toBe("0");
      expect(quote.maxFeeAmount).toBe("0");
    });
  });

  describe("request validation / allowlists / bounds", () => {
    async function expectReject(patch: Partial<PaymentQuoteRequest>, code: string, config: Partial<NearIntentsConfig> = {}) {
      const { provider, calls } = makeProvider(() => jsonResponse(quotePayload()), config);
      await expectProviderError(provider.quote({ ...baseRequest, ...patch }), code, false);
      expect(calls).toHaveLength(0);
    }

    it("rejects unsupported chains, assets and privacy modes", async () => {
      await expectReject({ sourceChain: "eip155:1" }, "unsupported_chain");
      await expectReject({ destinationChain: "solana:mainnet" }, "unsupported_chain");
      await expectReject(
        { sourceAsset: "eip155:56/erc20:0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" },
        "unsupported_asset",
      );
      await expectReject({ sourceAsset: BASE_USDC }, "unsupported_asset");
      await expectReject({ privacyMode: "public" }, "unsupported_privacy");
      await expectReject({ privacyMode: "secret" }, "unsupported_privacy");
    });

    it("rejects invalid addresses, amounts and modes", async () => {
      await expectReject({ recipient: "0x1234" }, "invalid_request");
      await expectReject({ refundAddress: "not-an-address" }, "invalid_request");
      await expectReject({ amount: "1.5" }, "invalid_request");
      await expectReject({ amount: "0" }, "invalid_request");
      await expectReject({ amount: "-1" }, "invalid_request");
      await expectReject({ amount: "1000000000000000000000001" }, "amount_out_of_bounds");
      await expectReject({ amountMode: "flex_in" as never }, "invalid_request");
      await expectReject({ amount: "999" }, "amount_out_of_bounds", { minAmount: "1000" });
    });

    it("honors configured allowlists and privacy modes", async () => {
      const { provider } = makeProvider(() => jsonResponse(quotePayload()), {
        assets: [BSC_USDC],
        chains: ["eip155:56", "eip155:8453"],
        privacyModes: ["public"],
      });
      await expectProviderError(
        provider.quote({
          ...baseRequest,
          destinationChain: "eip155:56",
          destinationAsset: BSC_USDC,
          privacyMode: "basic",
        }),
        "unsupported_privacy",
        false,
      );
      await expectProviderError(
        provider.quote({ ...baseRequest, privacyMode: "public" }),
        "unsupported_asset",
        false,
      );
    });
  });

  describe("quote response validation", () => {
    async function expectInvalid(payload: unknown, code = "invalid_response", retryable = false) {
      const { provider } = makeProvider(() => jsonResponse(payload));
      return expectProviderError(provider.quote(baseRequest), code, retryable);
    }

    it("rejects echoed request mismatches (amount, refund, recipient, privacy, assets)", async () => {
      await expectInvalid(quotePayload({ quoteRequest: { refundTo: RECIPIENT } }), "quote_mismatch");
      await expectInvalid(quotePayload({ quoteRequest: { recipient: REFUND } }), "quote_mismatch");
      await expectInvalid(quotePayload({ quoteRequest: { amount: "999" } }), "quote_mismatch");
      await expectInvalid(quotePayload({ quoteRequest: { swapType: "EXACT_OUTPUT" } }), "quote_mismatch");
      await expectInvalid(quotePayload({ quoteRequest: { depositType: "INTENTS" } }), "quote_mismatch");
      await expectInvalid(quotePayload({ quoteRequest: { originAsset: "nep141:other.near" } }), "quote_mismatch");
      await expectInvalid(quotePayload({ quoteRequest: { confidentiality: undefined } }), "quote_mismatch");
    });

    it("rejects malformed envelope, deposit address, memo requirement and amounts", async () => {
      await expectInvalid(null, "invalid_response", true);
      await expectInvalid({});
      await expectInvalid(quotePayload({ quote: { depositAddress: "0xbad" } }));
      await expectInvalid(quotePayload({ quote: { depositMemo: "123456" } }), "unsupported_deposit_memo");
      await expectInvalid(quotePayload({ quote: { amountIn: 1000 } }));
      await expectInvalid(quotePayload({ quote: { amountOut: "1.5" } }));
      await expectInvalid(quotePayload({ quote: { minAmountOut: "999999" } }));
      await expectInvalid(quotePayload({ quote: { amountIn: "999000000000000000" } }), "quote_mismatch");
      await expectInvalid(quotePayload({ quote: { withdrawFee: "abc" } }));
      await expectInvalid(quotePayload({ quote: { deadline: "not-a-date" } }));
    });

    it("fails closed on missing or invalid privacy disclosures", () => {
      const valid = {
        hides: ["Requested confidential swap execution on a private shard."],
        leaks: ["Source-chain deposit and destination-chain payout remain public."],
        trust: ["The provider's private shard infrastructure."],
        notes: "Based on provider documentation.",
        basis: "documented",
      };
      expect(validatePrivacyDisclosure(valid)).toEqual(valid);
      expect(validatePrivacyDisclosure(undefined)).toBeNull();
      expect(validatePrivacyDisclosure(null)).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, basis: "verified" })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, hides: [] })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, hides: ["   "] })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, leaks: Array(9).fill("x") })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, trust: ["x".repeat(241)] })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, notes: "x".repeat(401) })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, hides: ["<script>alert(1)</script>"] })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, leaks: ["bad\u0000char"] })).toBeNull();
      expect(validatePrivacyDisclosure({ ...valid, extra: "field" })).toBeNull();
      expect(validatePrivacyDisclosure({ hides: valid.hides, leaks: valid.leaks, trust: valid.trust })).toBeNull();
    });
  });

  describe("dryQuote (read-only preflight)", () => {
    function dryPayload(overrides: { quote?: Record<string, unknown>; quoteRequest?: Record<string, unknown> } = {}) {
      const payload = quotePayload(overrides);
      // A dry quote allocates nothing: drop depositAddress/depositMemo.
      delete (payload.quote as Record<string, unknown>).depositAddress;
      delete (payload.quote as Record<string, unknown>).depositMemo;
      return payload;
    }

    it("sends dry:true with the same validated mapping and returns a bounded preview", async () => {
      const { provider, calls } = makeProvider(() => jsonResponse(dryPayload()));
      const preview = await provider.dryQuote(baseRequest);

      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("https://1click.test/v0/quote");
      expect(calls[0].init.method).toBe("POST");
      expect(JSON.parse(String(calls[0].init.body))).toEqual({
        dry: true,
        swapType: "EXACT_INPUT",
        slippageTolerance: 100,
        originAsset: PROVIDER_BSC_USDC,
        depositType: "ORIGIN_CHAIN",
        destinationAsset: PROVIDER_BASE_USDC,
        amount: ONE_USDC_BSC,
        refundTo: REFUND,
        refundType: "ORIGIN_CHAIN",
        recipient: RECIPIENT,
        recipientType: "DESTINATION_CHAIN",
        deadline: "2026-12-21T00:05:00.000Z",
        confidentiality: "basic",
      });
      expect(preview).toEqual({
        sourceChain: "eip155:56",
        sourceAsset: BSC_USDC,
        sourceAmount: ONE_USDC_BSC,
        destinationChain: "eip155:8453",
        destinationAsset: BASE_USDC,
        destinationAmount: "990000",
        destinationMinAmount: "985000",
        feeAsset: BASE_USDC,
        feeAmount: "1000",
        maxFeeAmount: "1000",
        privacyMode: "basic",
        privacyDisclosure: expect.objectContaining({ basis: "documented" }),
        expiresAt: "2026-12-21T00:04:00.000Z",
        routeAvailable: true,
      });
      expect(preview).not.toHaveProperty("depositAddress");
      expect(preview).not.toHaveProperty("depositMemo");
      expect(validatePrivacyDisclosure(preview.privacyDisclosure)).toEqual(preview.privacyDisclosure);
      // Never calls deposit submit or status.
      for (const call of calls) expect(call.url).not.toMatch(/\/v0\/(status|deposit\/submit)/);
    });

    it("tolerates an empty or present deposit memo/address in the dry response", async () => {
      for (const quoteOverride of [
        { depositAddress: DEPOSIT },
        { depositMemo: "" },
        { depositMemo: "123456" },
      ]) {
        const { provider } = makeProvider(() =>
          jsonResponse(quotePayload({ quote: { depositAddress: DEPOSIT, ...quoteOverride } })),
        );
        const preview = await provider.dryQuote(baseRequest);
        expect(preview.routeAvailable).toBe(true);
        expect(preview).not.toHaveProperty("depositAddress");
      }
    });

    it("supports exact_out dry previews and applies the guaranteed output minimum", async () => {
      const { provider, calls } = makeProvider(() =>
        jsonResponse(
          dryPayload({
            quoteRequest: { swapType: "EXACT_OUTPUT", amount: "1000000" },
            quote: {
              amountIn: "1010000000000000000",
              minAmountIn: "1000000000000000000",
              amountOut: "1000000",
              minAmountOut: "1000000",
            },
          }),
        ),
      );
      const preview = await provider.dryQuote({ ...baseRequest, amount: "1000000", amountMode: "exact_out" });
      expect(JSON.parse(String(calls[0].init.body)).swapType).toBe("EXACT_OUTPUT");
      expect(preview.sourceAmount).toBe("1010000000000000000");
      expect(preview.destinationAmount).toBe("1000000");
      expect(preview.destinationMinAmount).toBe("1000000");
    });

    it("rejects echoed request mismatches (privacy, amount, route, recipient) fail-closed", async () => {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ quoteRequest: { confidentiality: "public" } }, "quote_mismatch"],
        [{ quoteRequest: { confidentiality: undefined } }, "quote_mismatch"],
        [{ quoteRequest: { amount: "999" } }, "quote_mismatch"],
        [{ quoteRequest: { originAsset: "nep141:other.near" } }, "quote_mismatch"],
        [{ quoteRequest: { recipient: REFUND } }, "quote_mismatch"],
        [{ quoteRequest: { refundTo: RECIPIENT } }, "quote_mismatch"],
        [{ quote: { amountIn: "999000000000000000" } }, "quote_mismatch"],
      ];
      for (const [override, code] of cases) {
        const { provider } = makeProvider(() => jsonResponse(dryPayload(override)));
        await expectProviderError(provider.dryQuote(baseRequest), code, false);
      }
      const { provider } = makeProvider(() =>
        jsonResponse(
          dryPayload({
            quoteRequest: { swapType: "EXACT_OUTPUT", amount: "1000000" },
            quote: {
              amountIn: "1010000000000000000",
              minAmountIn: "1000000000000000000",
              amountOut: "1000000",
              minAmountOut: "999999",
            },
          }),
        ),
      );
      await expectProviderError(
        provider.dryQuote({ ...baseRequest, amount: "1000000", amountMode: "exact_out" }),
        "quote_minimum_not_guaranteed",
      );
    });

    it("rejects malformed or incomplete dry responses with invalid_response", async () => {
      const payloads: unknown[] = [
        null,
        {},
        { correlationId: "corr-1" },
        { ...dryPayload(), quote: { ...(dryPayload().quote as Record<string, unknown>), amountOut: "1.5" } },
        { ...dryPayload(), quote: { ...(dryPayload().quote as Record<string, unknown>), deadline: "not-a-date" } },
        { ...dryPayload(), quote: { ...(dryPayload().quote as Record<string, unknown>), deadline: "2026-12-20T23:59:00Z" } },
        "not-json",
      ];
      for (const payload of payloads) {
        const { provider } = makeProvider(() => jsonResponse(payload));
        const promise = provider.dryQuote(baseRequest);
        // A past deadline is quote_expired; malformed payloads are invalid_response.
        try {
          await promise;
          throw new Error("expected PaymentProviderError");
        } catch (err) {
          expect(err).toBeInstanceOf(PaymentProviderError);
          const code = (err as PaymentProviderError).code;
          expect(["invalid_response", "quote_expired"]).toContain(code);
          expect((err as PaymentProviderError).message).not.toContain(API_KEY);
        }
      }
    });

    it("fails closed on missing/invalid provider privacy disclosure validation", () => {
      // The provider builds its disclosure itself; the validator still rejects
      // missing or malformed disclosure shapes.
      expect(validatePrivacyDisclosure(undefined)).toBeNull();
      expect(validatePrivacyDisclosure({})).toBeNull();
      expect(validatePrivacyDisclosure({ hides: [], leaks: ["x"], trust: ["y"], basis: "documented" })).toBeNull();
      expect(validatePrivacyDisclosure({ hides: ["x"], leaks: ["y"], trust: ["z"], basis: "unknown" })).toBeNull();
    });

    it("surfaces routeAvailable:false with a bounded sanitized reason", async () => {
      const { provider } = makeProvider(() =>
        jsonResponse({ ...dryPayload(), routeAvailable: false, reason: "no_route\nsecret" }),
      );
      const preview = await provider.dryQuote(baseRequest);
      expect(preview.routeAvailable).toBe(false);
      expect(preview.reason).toBe("no_route secret");
    });

    it("reuses the bounded client (timeout, retry, size limit) and never calls submit/status", async () => {
      const { provider, calls, sleep } = makeProvider(
        () => {
          throw new Error("The operation was aborted due to timeout");
        },
        { maxRetries: 1, retryBackoffMs: 10 },
      );
      await expectProviderError(provider.dryQuote(baseRequest), "provider_timeout", true);
      expect(calls).toHaveLength(2);
      expect(calls.every((c) => c.url === "https://1click.test/v0/quote")).toBe(true);
      expect(sleep).toHaveBeenCalledTimes(1);

      const oversized = makeProvider(
        () => jsonResponse(JSON.stringify(dryPayload()), { headers: { "content-length": "999999" } }),
        { maxResponseBytes: 1024 },
      );
      await expectProviderError(oversized.provider.dryQuote(baseRequest), "invalid_response", true);
      expect(oversized.calls.every((c) => c.url === "https://1click.test/v0/quote")).toBe(true);
    });
  });

  describe("transport bounds", () => {
    it("maps timeouts and retries bounded times (retryable)", async () => {
      jest.useRealTimers();
      const timeoutError = () => {
        throw new Error("The operation was aborted due to timeout");
      };
      const calls: Array<{ url: string; init: RequestInit }> = [];
      const sleep = jest.fn(async () => undefined);
      const provider = new NearIntentsPaymentProvider(
        makeConfig({ maxRetries: 2, retryBackoffMs: 1 }),
        {
          fetchImpl: async (url, init) => {
            calls.push({ url, init });
            return timeoutError() as never;
          },
          sleep,
          now: () => new Date(NOW),
        },
      );
      const err = await expectProviderError(provider.quote(baseRequest), "provider_timeout", true);
      expect(calls).toHaveLength(3);
      expect(sleep).toHaveBeenCalledTimes(2);
      expect(err.message).not.toContain(API_KEY);
    });

    it("retries 429 and 5xx and succeeds on a later attempt", async () => {
      let n = 0;
      const { provider, calls, sleep } = makeProvider(() => {
        n += 1;
        if (n === 1) return jsonResponse({ message: "slow down" }, { status: 429, headers: { "retry-after": "0" } });
        if (n === 2) return jsonResponse({ message: "oops" }, { status: 503 });
        return jsonResponse(quotePayload());
      }, { maxRetries: 3, retryBackoffMs: 1 });
      const quote = await provider.quote(baseRequest);
      expect(quote.providerRef).toBe("corr-1");
      expect(calls).toHaveLength(3);
      // First retry honors Retry-After: 0 (no sleep); second sleeps for 503.
      expect(sleep).toHaveBeenCalledTimes(1);
    });

    it("fails closed on exhausted 5xx, network errors, 401 and 400 without retrying non-retryables", async () => {
      const exhausted = makeProvider(() => jsonResponse({ message: "x" }, { status: 500 }), {
        maxRetries: 2,
        retryBackoffMs: 0,
      });
      await expectProviderError(exhausted.provider.quote(baseRequest), "provider_unavailable", true);
      expect(exhausted.calls).toHaveLength(3);

      const network = makeProvider(() => {
        throw new TypeError("fetch failed");
      }, { maxRetries: 1, retryBackoffMs: 0 });
      await expectProviderError(network.provider.quote(baseRequest), "provider_network", true);
      expect(network.calls).toHaveLength(2);

      const auth = makeProvider(() => jsonResponse({ message: "unauthorized" }, { status: 401 }), {
        maxRetries: 2,
        retryBackoffMs: 0,
      });
      await expectProviderError(auth.provider.quote(baseRequest), "provider_auth", false);
      expect(auth.calls).toHaveLength(1);

      const bad = makeProvider(() => jsonResponse({ message: "bad" }, { status: 400 }), {
        maxRetries: 2,
        retryBackoffMs: 0,
      });
      await expectProviderError(bad.provider.quote(baseRequest), "provider_rejected", false);
      expect(bad.calls).toHaveLength(1);

      const redirect = makeProvider(() => {
        throw new TypeError("unexpected redirect");
      });
      await expectProviderError(redirect.provider.quote(baseRequest), "provider_redirect", false);
    });

    it("maps malformed JSON, non-object JSON and oversized bodies to invalid_response", async () => {
      const invalidJson = makeProvider(() => jsonResponse("{not-json"));
      await expectProviderError(invalidJson.provider.quote(baseRequest), "invalid_response", true);

      const arrayBody = makeProvider(() => jsonResponse([1, 2, 3]));
      await expectProviderError(arrayBody.provider.quote(baseRequest), "invalid_response", true);

      const bigBody = makeProvider(() => jsonResponse({ pad: "x".repeat(2048) }), {
        maxResponseBytes: 1024,
      });
      await expectProviderError(bigBody.provider.quote(baseRequest), "invalid_response", true);

      const hugeHeader = makeProvider(
        () =>
          new Response(JSON.stringify(quotePayload()), {
            status: 200,
            headers: { "content-length": "999999" },
          }),
        { maxResponseBytes: 1024 },
      );
      await expectProviderError(hugeHeader.provider.quote(baseRequest), "invalid_response", true);
    });
  });

  describe("prepareFunding", () => {
    it("returns a funding plan bound exactly to the approved quote", async () => {
      const { provider } = makeProvider(() => jsonResponse(quotePayload()));
      const quote = await provider.quote(baseRequest);
      const plan = await provider.prepareFunding(quote, RECIPIENT);
      expect(plan).toEqual({
        providerRef: quote.providerRef,
        quoteId: quote.quoteId,
        fundingKind: "origin_chain_deposit",
        sourceChain: quote.sourceChain,
        sourceAsset: quote.sourceAsset,
        sourceAmount: quote.sourceAmount,
        destinationChain: quote.destinationChain,
        destinationAsset: quote.destinationAsset,
        destinationAmount: quote.destinationAmount,
        destinationMinAmount: quote.destinationMinAmount,
        feeAsset: quote.feeAsset,
        feeAmount: quote.feeAmount,
        maxFeeAmount: quote.maxFeeAmount,
        depositAddress: quote.depositAddress,
        refundAddress: quote.refundAddress,
        expiresAt: quote.expiresAt,
      });
      expect(plan.expiresAt).not.toBe(quote.expiresAt);
    });

    it("rejects expired quotes (retryable), invalid recipients and unsupported routes", async () => {
      const { provider } = makeProvider(() => jsonResponse(quotePayload()));
      const quote = await provider.quote(baseRequest);
      await expectProviderError(
        provider.prepareFunding({ ...quote, expiresAt: new Date(NOW.getTime() - 1) }, RECIPIENT),
        "quote_expired",
        true,
      );
      await expectProviderError(provider.prepareFunding(quote, "0xbad"), "invalid_request", false);
      await expectProviderError(
        provider.prepareFunding({ ...quote, sourceAsset: "eip155:56/erc20:0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" }, RECIPIENT),
        "unsupported_route",
        false,
      );
      await expectProviderError(
        provider.prepareFunding({ ...quote, destinationMinAmount: "990001" }, RECIPIENT),
        "invalid_quote",
        false,
      );
    });

    it("never extends a quote deadline beyond the server TTL", async () => {
      const { provider } = makeProvider(() => jsonResponse(quotePayload()));
      const quote = await provider.quote(baseRequest);
      const plan = await provider.prepareFunding(
        { ...quote, expiresAt: new Date(NOW.getTime() + 86_400_000) },
        RECIPIENT,
      );
      expect(plan.expiresAt).toEqual(new Date(NOW.getTime() + 300_000));
    });
  });

  describe("getStatus", () => {
    it("maps every documented 1Click state and preserves partial/refund/failed distinctions", async () => {
      const cases: Array<{
        status: string;
        state: string;
        swapDetails?: Record<string, unknown>;
        expectDelivered: string | null;
        expectRefunded: string | null;
        expectReason?: string | null;
      }> = [
        { status: "PENDING_DEPOSIT", state: "pending", expectDelivered: null, expectRefunded: null },
        { status: "KNOWN_DEPOSIT_TX", state: "funded", expectDelivered: null, expectRefunded: null },
        {
          status: "INCOMPLETE_DEPOSIT",
          state: "partial",
          expectDelivered: null,
          expectRefunded: null,
          expectReason: "incomplete_deposit",
        },
        { status: "PROCESSING", state: "settling", expectDelivered: null, expectRefunded: null },
        {
          status: "SUCCESS",
          state: "completed",
          swapDetails: { amountOut: "990000" },
          expectDelivered: "990000",
          expectRefunded: null,
        },
        {
          status: "REFUNDED",
          state: "refunded",
          swapDetails: { refundedAmount: ONE_USDC_BSC, refundReason: "PARTIAL_DEPOSIT" },
          expectDelivered: null,
          expectRefunded: ONE_USDC_BSC,
          expectReason: "PARTIAL_DEPOSIT",
        },
        {
          status: "REFUNDED",
          state: "refunded",
          swapDetails: { refundedAmount: "0" },
          expectDelivered: null,
          expectRefunded: null,
          expectReason: null,
        },
        {
          status: "FAILED",
          state: "failed",
          swapDetails: {},
          expectDelivered: null,
          expectRefunded: null,
          expectReason: "provider_failed",
        },
      ];
      for (const c of cases) {
        const { provider } = makeProvider(() =>
          jsonResponse(statusPayload({ status: c.status, swapDetails: c.swapDetails ?? {} })),
        );
        const result = await provider.getStatus(statusRequest);
        expect(result.state).toBe(c.state);
        expect(result.corroborated).toBe(true);
        expect(result.providerRef).toBe("corr-1");
        expect(result.chainTxHash).toBe(ORIGIN_TX);
        expect(result.deliveredAmount).toBe(c.expectDelivered);
        expect(result.refundedAmount).toBe(c.expectRefunded);
        if (c.expectReason !== undefined) expect(result.reason).toBe(c.expectReason);
        expect(result.txRefs).toEqual([ORIGIN_TX, DEST_TX, "near-tx-hash-001", "intent-hash-0001"]);
        expect(result.observedAt).toEqual(NOW);
      }
    });

    it("queries the status endpoint with no-store, cache-bust and optional memo", async () => {
      const { provider, calls } = makeProvider(() => jsonResponse(statusPayload()));
      await provider.getStatus({ ...statusRequest, depositMemo: "123456" });
      expect(calls).toHaveLength(1);
      const url = new URL(calls[0].url);
      expect(`${url.origin}${url.pathname}`).toBe("https://1click.test/v0/status");
      expect(url.searchParams.get("depositAddress")).toBe(DEPOSIT);
      expect(url.searchParams.get("depositMemo")).toBe("123456");
      expect(url.searchParams.get("ts")).toMatch(/^\d+$/);
      expect(calls[0].init.method).toBe("GET");
      expect(calls[0].init.redirect).toBe("error");
      expect(header(calls[0].init, "cache-control")).toBe("no-store");
      expect(header(calls[0].init, "x-api-key")).toBe(API_KEY);
    });

    it("never treats a destination-chain hash as the source chainTxHash, nor invents amounts", async () => {
      const { provider } = makeProvider(() =>
        jsonResponse(
          statusPayload({
            status: "SUCCESS",
            swapDetails: {
              originChainTxHashes: [],
              destinationChainTxHashes: [{ hash: DEST_TX }],
              amountOut: 990000,
              refundedAmount: "1.5",
            },
          }),
        ),
      );
      const result = await provider.getStatus(statusRequest);
      expect(result.corroborated).toBe(true);
      expect(result.state).toBe("completed");
      expect(result.chainTxHash).toBeNull();
      expect(result.txRefs).toContain(DEST_TX);
      expect(result.deliveredAmount).toBeNull();
      expect(result.refundedAmount).toBeNull();
    });

    it("bounds txRefs and keeps provider state unverified on reference mismatch or unknown state", async () => {
      const many = Array.from({ length: 30 }, (_, i) => ({ hash: `0x${String(i).padStart(64, "0")}` }));
      const bounded = makeProvider(() =>
        jsonResponse(statusPayload({ swapDetails: { originChainTxHashes: many } })),
      );
      const boundedStatus = await bounded.provider.getStatus(statusRequest);
      expect(boundedStatus.txRefs?.length).toBeLessThanOrEqual(16);

      const depositMismatch = makeProvider(() =>
        jsonResponse(statusPayload({ depositAddress: `0x${"44".repeat(20)}` })),
      );
      const mismatch = await depositMismatch.provider.getStatus(statusRequest);
      expect(mismatch).toMatchObject({
        state: "unknown",
        corroborated: false,
        reason: "deposit_address_mismatch",
        chainTxHash: null,
        deliveredAmount: null,
        refundedAmount: null,
        txRefs: [],
      });

      const refMismatch = makeProvider(() =>
        jsonResponse(statusPayload({ correlationId: "other-corr" })),
      );
      expect(await refMismatch.provider.getStatus(statusRequest)).toMatchObject({
        state: "unknown",
        corroborated: false,
        reason: "provider_reference_mismatch",
      });

      const baseStatus = statusPayload();
      const quoteIdMismatch = makeProvider(() =>
        jsonResponse({
          ...baseStatus,
          quoteResponse: {
            correlationId: "corr-1",
            timestamp: "2026-12-21T00:00:00Z",
            signature: "sig",
            quoteRequest: quoteEcho(),
            quote: { depositAddress: DEPOSIT, quoteId: "other-quote" },
          },
        }),
      );
      expect(
        await quoteIdMismatch.provider.getStatus({ ...statusRequest, quoteId: "corr-1" }),
      ).toMatchObject({ state: "unknown", corroborated: false, reason: "provider_reference_mismatch" });

      const unfamiliar = makeProvider(() => jsonResponse(statusPayload({ status: "BRIDGING" })));
      expect(await unfamiliar.provider.getStatus(statusRequest)).toMatchObject({
        state: "unknown",
        corroborated: false,
        reason: "unrecognized_provider_status",
      });
    });

    it("handles missing deposit address, 404 and malformed status responses safely", async () => {
      const missing = makeProvider(() => jsonResponse(statusPayload()));
      const missingResult = await missing.provider.getStatus({ ...statusRequest, depositAddress: null });
      expect(missingResult).toMatchObject({
        state: "unknown",
        corroborated: false,
        reason: "missing_deposit_address",
      });
      expect(missing.calls).toHaveLength(0);

      const notFound = makeProvider(() => jsonResponse({ message: "not found" }, { status: 404 }));
      expect(await notFound.provider.getStatus(statusRequest)).toMatchObject({
        state: "unknown",
        corroborated: false,
        reason: "deposit_not_found",
      });

      const malformed = makeProvider(() => jsonResponse(statusPayload({ omitSwapDetails: true })));
      await expectProviderError(malformed.provider.getStatus(statusRequest), "invalid_response", false);

      const rateLimited = makeProvider(() => jsonResponse({ message: "slow" }, { status: 429 }));
      await expectProviderError(rateLimited.provider.getStatus(statusRequest), "rate_limited", true);
    });
  });

  describe("notifyDeposit", () => {
    it("posts the deposit hash (and memo) then maps the corroborated status", async () => {
      const { provider, calls } = makeProvider(() =>
        jsonResponse(statusPayload({ status: "PROCESSING" })),
      );
      const result = await provider.notifyDeposit({
        ...statusRequest,
        chainTxHash: ORIGIN_TX,
        depositMemo: "123456",
      });
      expect(result.state).toBe("settling");
      expect(result.corroborated).toBe(true);
      expect(calls[0].url).toBe("https://1click.test/v0/deposit/submit");
      expect(calls[0].init.method).toBe("POST");
      expect(JSON.parse(String(calls[0].init.body))).toEqual({
        txHash: ORIGIN_TX,
        depositAddress: DEPOSIT,
        memo: "123456",
      });
    });

    it("requires a valid deposit address and transaction hash without calling the provider", async () => {
      const { provider, calls } = makeProvider(() => jsonResponse(statusPayload()));
      await expectProviderError(
        provider.notifyDeposit({ ...statusRequest, chainTxHash: null }),
        "invalid_request",
        false,
      );
      await expectProviderError(
        provider.notifyDeposit({ ...statusRequest, chainTxHash: "short" }),
        "invalid_request",
        false,
      );
      await expectProviderError(
        provider.notifyDeposit({ ...statusRequest, depositAddress: null, chainTxHash: ORIGIN_TX }),
        "invalid_request",
        false,
      );
      expect(calls).toHaveLength(0);
    });
  });

  describe("secret handling + coordinator shape", () => {
    it("never includes credentials in provider results or errors and never logs", async () => {
      const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const failure = makeProvider(() => jsonResponse({ message: API_KEY }, { status: 500 }));
        const err = await expectProviderError(failure.provider.quote(baseRequest), "provider_unavailable", true);
        expect(err.message).not.toContain(API_KEY);
        expect(JSON.stringify(err)).not.toContain(API_KEY);

        const ok = makeProvider(() => jsonResponse(quotePayload()));
        const quote = await ok.provider.quote(baseRequest);
        expect(JSON.stringify(quote)).not.toContain(API_KEY);
        const plan = await ok.provider.prepareFunding(quote, RECIPIENT);
        expect(JSON.stringify(plan)).not.toContain(API_KEY);
        expect(logSpy).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        logSpy.mockRestore();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it("round-trips through the coordinator quote view and funding plan shape", async () => {
      const { provider } = makeProvider(() => jsonResponse(quotePayload()));
      const quote = await provider.quote(baseRequest);
      const view = quoteViewFromProvider(quote, provider.name, provider.version, false);
      expect(view.simulated).toBe(false);
      expect(view.provider).toBe("near_intents");
      expect(view.sourceAmount).toBe(ONE_USDC_BSC);
      expect(view.destinationAmount).toBe("990000");
      expect(view.destinationMinAmount).toBe("985000");
      const roundTripped = providerQuoteFromView(view);
      expect(roundTripped).toEqual(quote);
      const plan = await provider.prepareFunding(roundTripped, RECIPIENT);
      expect(plan.providerRef).toBe(view.providerRef);
      expect(plan.quoteId).toBe(view.providerQuoteId);
      expect(plan.depositAddress).toBe(view.depositAddress);
      expect(plan.expiresAt.getTime()).toBeLessThanOrEqual(NOW.getTime() + 300_000);
    });
  });
});

describe("NEAR Intents config + provider selection", () => {
  function settingFrom(values: Record<string, string | undefined>) {
    return (key: string) => values[key];
  }

  it("defaults to the mock provider and keeps existing behavior unchanged", () => {
    const mock = new MockPaymentProvider();
    expect(selectPaymentProvider(settingFrom({}), mock)).toBe(mock);
    expect(selectPaymentProvider(settingFrom({ [PAYMENT_PROVIDER_MODE_KEY]: "mock" }), mock)).toBe(mock);
    expect(selectPaymentProvider(settingFrom({ [PAYMENT_PROVIDER_MODE_KEY]: " MOCK " }), mock)).toBe(mock);
  });

  it("selects the NEAR adapter only when explicitly configured with credentials", () => {
    const mock = new MockPaymentProvider();
    const provider = selectPaymentProvider(
      settingFrom({
        [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
        [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
      }),
      mock,
    );
    expect(provider).toBeInstanceOf(NearIntentsPaymentProvider);
    expect(provider.name).toBe("near_intents");
  });

  it("fails closed with a non-secret boot error when misconfigured", () => {
    const mock = new MockPaymentProvider();
    const expectConfigError = (values: Record<string, string | undefined>) => {
      try {
        selectPaymentProvider(settingFrom(values), mock);
        throw new Error("expected config error");
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
        const message = (err as Error).message;
        expect(message).not.toContain(API_KEY);
        expect(message).not.toContain(JWT);
        return message;
      }
    };
    expect(expectConfigError({ [PAYMENT_PROVIDER_MODE_KEY]: "unknown" })).toContain("not supported");
    expect(expectConfigError({ [PAYMENT_PROVIDER_MODE_KEY]: "near_intents" })).toContain(
      "NEAR_INTENTS_API_KEY",
    );
    expect(
      expectConfigError({
        [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
        [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
        [NEAR_INTENTS_ENV_KEYS.apiBase]: "http://insecure.test",
      }),
    ).toContain("HTTPS");
    expect(
      expectConfigError({
        [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
        [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
        [NEAR_INTENTS_ENV_KEYS.assetMap]: "{bad json",
      }),
    ).toContain("NEAR_INTENTS_ASSET_MAP");
    expect(
      expectConfigError({
        [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
        [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
        [NEAR_INTENTS_ENV_KEYS.quoteTtlMs]: "9999999",
      }),
    ).toContain("NEAR_INTENTS_QUOTE_TTL_MS");
    expect(
      expectConfigError({
        [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
        [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
        [NEAR_INTENTS_ENV_KEYS.privacyModes]: "basic,secret",
      }),
    ).toContain("NEAR_INTENTS_PRIVACY_MODES");
    expect(
      expectConfigError({
        [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
        [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
        [NEAR_INTENTS_ENV_KEYS.assets]: "eip155:56/erc20:0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      }),
    ).toContain("NEAR_INTENTS_ASSETS");
    expect(
      expectConfigError({
        [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
        [NEAR_INTENTS_ENV_KEYS.apiKey]: "bad key\ninjected",
      }),
    ).toContain("NEAR_INTENTS_API_KEY");
  });

  it("uses the researched default asset map and fail-closed defaults", () => {
    const config = readNearIntentsConfig(
      settingFrom({ [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY }),
    );
    expect(config.assetMap["eip155:56/slip44:60"]).toBe("nep141:bnb.omdep.near");
    expect(config.assetMap[BSC_USDC]).toBe(PROVIDER_BSC_USDC);
    expect(config.assetMap["eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955"]).toBe(
      "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
    );
    expect(config.assetMap[BASE_USDC]).toBe(PROVIDER_BASE_USDC);
    expect(config.apiBase).toBe("https://1click.chaindefuser.com");
    expect(config.privacyModes).toEqual(["basic"]);
    expect(config.chains).toEqual(expect.arrayContaining(["eip155:56", "eip155:8453"]));
    expect(config.quoteTtlMs).toBe(300_000);
    expect(config.minAmount).toBe("1");
  });

  it("supports operator asset-map overrides and normalized allowlists", () => {
    const config = readNearIntentsConfig(
      settingFrom({
        [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
        [NEAR_INTENTS_ENV_KEYS.assetMap]: JSON.stringify({
          "eip155:56/erc20:0xABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD": "nep141:custom.omdep.near",
        }),
        [NEAR_INTENTS_ENV_KEYS.assets]: "EIP155:56/ERC20:0xabcdefabcdefabcdefabcdefabcdefabcdefabcd".toLowerCase(),
        [NEAR_INTENTS_ENV_KEYS.privacyModes]: "public,basic,advanced",
        [NEAR_INTENTS_ENV_KEYS.apiBase]: "https://1click.example.test/",
      }),
    );
    expect(config.assets).toEqual(["eip155:56/erc20:0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"]);
    expect(config.assetMap["eip155:56/erc20:0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"]).toBe(
      "nep141:custom.omdep.near",
    );
    expect(config.privacyModes).toEqual(["public", "basic", "advanced"]);
    expect(config.apiBase).toBe("https://1click.example.test");
  });

  it("wires PAYMENT_PROVIDER through the Nest module with config fail-closed", async () => {
    const makeModule = async (values: Record<string, string>) => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            load: [() => values],
          }),
          PaymentsIntegrationModule,
        ],
      }).compile();
      return moduleRef;
    };

    const defaultModule = await makeModule({});
    expect(defaultModule.get(PAYMENT_PROVIDER)).toBeInstanceOf(MockPaymentProvider);
    await defaultModule.close();

    const nearModule = await makeModule({
      [PAYMENT_PROVIDER_MODE_KEY]: "near_intents",
      [NEAR_INTENTS_ENV_KEYS.apiKey]: API_KEY,
    });
    expect(nearModule.get(PAYMENT_PROVIDER)).toBeInstanceOf(NearIntentsPaymentProvider);
    await nearModule.close();

    await expect(makeModule({ [PAYMENT_PROVIDER_MODE_KEY]: "near_intents" })).rejects.toThrow(
      "NEAR_INTENTS_API_KEY",
    );
  });
});
