import { NotFoundException } from "@nestjs/common";
import { SwapService } from "../../../../../src/modules/money/services/wallet/swap.service";

jest.mock("../../../../../src/shared/solana-relay", () => ({
  relayerKeypair: () => ({ publicKey: { toBase58: () => "11111111111111111111111111111111" } }),
}));

const mockSolanaState = { feeAta: null as unknown };

jest.mock("@peridotvault/pid-solana", () => ({
  PublicKey: class PublicKey {
    constructor(readonly value: string) {}
  },
  deriveAssociatedTokenAddress: async () => ({ toBase58: () => "FeeAta1111111111111111111111111111111111111" }),
  SolanaRpc: class SolanaRpc {
    async getAccountInfo() {
      return mockSolanaState.feeAta;
    }
  },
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
  const chains = {
    solanaChain: jest.fn(async () => ({ reference: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" })),
    solanaRpcUrl: jest.fn(async () => "http://localhost:8899"),
  };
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
  beforeEach(() => {
    mockSolanaState.feeAta = null;
  });

  it("prepends an idempotent fee ATA create paid by the taker when the fee ATA is missing", async () => {
    const { service } = setup();
    const quote = await service.quote(
      "pid_01HASH",
      { inputMint: SOL, outputMint: USDC, amount: "1000000" },
      undefined,
      OWNER,
    );
    expect(quote.calls).toHaveLength(2);
    expect(quote.calls[0].target).toBe("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    expect(quote.calls[0].data).toBe("AQ");
    expect(quote.calls[0].metas[0]).toEqual({ address: OWNER, writable: true, signer: true });
    expect(quote.calls[0].metas[1]).toEqual({ address: "FeeAta1111111111111111111111111111111111111", writable: true, signer: false });
    expect(quote.calls[0].metas[3]).toEqual({ address: USDC, writable: false, signer: false });
    expect(quote.calls[1].target).toBe(JUP);
  });

  it("skips the fee ATA create once the fee ATA exists", async () => {
    mockSolanaState.feeAta = { data: Buffer.alloc(0) };
    const { service } = setup();
    const quote = await service.quote(
      "pid_01HASH",
      { inputMint: SOL, outputMint: USDC, amount: "1000000" },
      undefined,
      OWNER,
    );
    expect(quote.calls).toHaveLength(1);
    expect(quote.calls[0].target).toBe(JUP);
  });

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
