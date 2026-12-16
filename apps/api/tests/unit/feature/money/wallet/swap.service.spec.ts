import { NotFoundException } from "@nestjs/common";
import { SwapService } from "../../../../../src/modules/money/services/wallet/swap.service";

jest.mock("../../../../../src/shared/solana-relay", () => ({
  relayerKeypair: () => ({ publicKey: { toBase58: () => "11111111111111111111111111111111" } }),
}));

jest.mock("@peridotvault/pid-solana", () => ({
  PublicKey: class PublicKey {
    constructor(readonly value: string) {}
  },
  deriveAssociatedTokenAddress: async () => ({ toBase58: () => "FeeAta1111111111111111111111111111111111111" }),
}));

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const OWNER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const SMART = "SysvarRent111111111111111111111111111111111";
const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

function setup({ linked = true } = {}) {
  const prisma = {
    identityCredential: { findFirst: jest.fn(async () => (linked ? { id: "cred-1" } : null)) },
    chain: { findUnique: jest.fn(async () => ({ id: "chain-sol" })) },
    chainAccount: { findFirst: jest.fn(async () => ({ address: SMART, status: "active" })) },
  };
  const config = { get: () => undefined, getOrThrow: () => "" };
  const chains = { solanaChain: jest.fn(async () => ({ reference: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" })) };
  const jupiter = {
    build: jest.fn(async (req: { inputMint: string; outputMint: string }) => ({
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      inAmount: "1000000",
      outAmount: "250000",
      otherAmountThreshold: "248750",
      priceImpactPct: "0.01",
      routeLabels: ["Raydium"],
      calls: [{ target: JUP, metas: [{ address: OWNER, writable: true, signer: true }], data: "AAAA" }],
      lookupTables: ["ALT1111111111111111111111111111111111111111"],
    })),
  };
  const service = new SwapService(prisma as never, config as never, chains as never, jupiter as never);
  return { service, prisma, jupiter };
}

describe("SwapService external wallet quotes", () => {
  it("uses the linked owner as taker and does not store the quote for execute-batch replay", async () => {
    const { service, jupiter } = setup();
    const quote = await service.quote(
      "pid_01HASH",
      { inputMint: SOL, outputMint: USDC, amount: "1000000" },
      undefined,
      OWNER,
    );

    expect(jupiter.build).toHaveBeenCalledWith(expect.objectContaining({ taker: OWNER, platformFeeBps: 50 }));
    expect(quote.taker).toBe(OWNER);
    expect(quote.feeMint).toBe(USDC);
    expect(quote.feeAmount).toBe("1250");
    expect(() => service.verifyQuote("pid_01HASH", quote.quoteId, quote.calls)).toThrow(/expired/);
    const smart = await service.quote("pid_01HASH", { inputMint: SOL, outputMint: USDC, amount: "1000000" }, undefined);
    expect(service.verifyQuote("pid_01HASH", smart.quoteId, smart.calls)).toEqual(["ALT1111111111111111111111111111111111111111"]);
    expect(service.verifyQuote("pid_01HASH", smart.quoteId, smart.calls)).toEqual(["ALT1111111111111111111111111111111111111111"]);
  });

  it("rejects an owner that is not a linked Solana wallet of the identity", async () => {
    const { service, jupiter } = setup({ linked: false });
    await expect(
      service.quote("pid_01HASH", { inputMint: SOL, outputMint: USDC, amount: "1000000" }, undefined, OWNER),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(jupiter.build).not.toHaveBeenCalled();
  });

  it("charges no fee when neither side is SOL, USDC, or USDT", async () => {
    const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const { service, jupiter } = setup();
    const quote = await service.quote(
      "pid_01HASH",
      { inputMint: BONK, outputMint: WIF, amount: "1000000" },
      undefined,
      OWNER,
    );
    expect(jupiter.build).toHaveBeenCalledWith(
      expect.not.objectContaining({ feeAccount: expect.anything() }),
    );
    expect(jupiter.build).toHaveBeenCalledWith(expect.objectContaining({ platformFeeBps: 0 }));
    expect(quote.feeBps).toBe(0);
    expect(quote.feeAmount).toBe("0");
  });

  it("uses an accepted side coin for the fee on exotic pairs", async () => {
    const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const { service, jupiter } = setup();
    const quote = await service.quote(
      "pid_01HASH",
      { inputMint: BONK, outputMint: USDC, amount: "1000000" },
      undefined,
      OWNER,
    );
    expect(jupiter.build).toHaveBeenCalledWith(expect.objectContaining({ platformFeeBps: 50 }));
    expect(quote.feeMint).toBe(USDC);
    expect(quote.feeAmount).toBe("1250");
  });
});
