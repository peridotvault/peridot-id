import { BadRequestException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { EvmSwapService } from "../../../../../src/modules/money/services/wallet/evm-swap.service";
import { KyberSwapError, NATIVE_EVM } from "../../../../../src/integrations/market/kyberswap-provider";

const OWNER = "0x00000000000000000000000000000000000000aB";
const TOKEN = "0x55d398326f99059ff775485246999027b3197955";
const FEE = "0x00000000000000000000000000000000000000fe";

function setup(opts: { linked?: boolean; chain?: any; config?: Record<string, string> } = {}) {
  const linked = opts.linked ?? true;
  const chain = opts.chain ?? { namespace: "eip155", reference: "56", isTestnet: false };
  const config = opts.config ?? {};
  const prisma = { identityCredential: { findFirst: jest.fn(async () => (linked ? { id: "cred" } : null)) } };
  const values: Record<string, string> = {
    PID_EVM_SWAP_FEE_RECIPIENT: FEE,
    ...config,
  };
  const cfg = { get: (key: string) => values[key] };
  const chains = {
    chainByReference: jest.fn(async () => chain),
    relayerSecretFor: jest.fn(async () => null),
  };
  const kyber = {
    quote: jest.fn(async (input: any) => ({
      routeSummary: { tokenIn: input.tokenIn, tokenOut: input.tokenOut, amountIn: input.amountIn, amountOut: "2000", routerAddress: "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", route: [[{ exchange: "pancake-v3" }]] },
      routerAddress: "0x6131b5fae19ea4f9d964eac0408e4408b66337b5",
      amountIn: input.amountIn, amountOut: "2000", tokenIn: input.tokenIn, tokenOut: input.tokenOut,
      routeLabels: ["pancake-v3"], gas: "200000",
    })),
    build: jest.fn(async () => ({
      routerAddress: "0x6131b5fae19ea4f9d964eac0408e4408b66337b5",
      data: "0xdeadbeef",
      transactionValue: "0",
      amountIn: "1000000",
      amountOut: "2000",
      gas: "200000",
    })),
  };
  const service = new EvmSwapService(prisma as never, cfg as never, chains as never, kyber as never);
  return { service, prisma, cfg, chains, kyber };
}

const input = {
  chainReference: "56",
  tokenIn: TOKEN,
  tokenOut: NATIVE_EVM.toUpperCase().replace("0X", "0x"),
  amountIn: "1000000",
  owner: OWNER,
};

describe("EvmSwapService", () => {
  it("quotes an external EVM wallet with the shared 50 bps fee and builds router calldata", async () => {
    const { service, prisma, kyber } = setup();
    const quote = await service.quote("pid_01HASH", { ...input, slippageBps: 100 });
    expect(prisma.identityCredential.findFirst).toHaveBeenCalledWith({
      where: { pid: "pid_01HASH", provider: "evm", providerUserId: OWNER.toLowerCase() },
      select: { id: true },
    });
    expect(kyber.quote).toHaveBeenCalledWith(expect.objectContaining({
      chainSlug: "bsc", tokenIn: TOKEN, tokenOut: NATIVE_EVM, amountIn: "1000000", feeBps: 50, feeReceiver: FEE,
    }));
    expect(kyber.build).toHaveBeenCalledWith(expect.objectContaining({
      chainSlug: "bsc", sender: OWNER.toLowerCase(), recipient: OWNER.toLowerCase(),
    }));
    expect(quote).toMatchObject({
      chainReference: "56",
      tokenIn: TOKEN,
      tokenOut: NATIVE_EVM,
      amountOut: "2000",
      minOut: "1980",
      feeBps: 50,
      feeAmount: "5000",
      feeToken: TOKEN,
      feeReceiver: FEE,
      routerAddress: "0x6131b5fae19ea4f9d964eac0408e4408b66337b5",
      data: "0xdeadbeef",
      owner: OWNER.toLowerCase(),
      routeLabels: ["pancake-v3"],
    });
  });

  it("rejects unlinked owners, unsupported/testnet chains and identical tokens", async () => {
    await expect(setup({ linked: false }).service.quote("pid_01HASH", input)).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup({ chain: { namespace: "eip155", reference: "56", isTestnet: true } }).service.quote("pid_01HASH", input)).rejects.toBeInstanceOf(BadRequestException);
    await expect(setup({ chain: { namespace: "eip155", reference: "999", isTestnet: false } }).service.quote("pid_01HASH", { ...input, chainReference: "999" })).rejects.toBeInstanceOf(BadRequestException);
    await expect(setup().service.quote("pid_01HASH", { ...input, tokenOut: TOKEN })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("fails closed when no EVM fee recipient is configured", async () => {
    const { service } = setup({ config: { PID_EVM_SWAP_FEE_RECIPIENT: "" } });
    await expect(service.quote("pid_01HASH", input)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("charges the fee in the swapped input token on token-to-token and token-to-native pairs", async () => {
    const tokenToToken = setup();
    const first = await tokenToToken.service.quote("pid_01HASH", {
      ...input,
      tokenOut: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
    });
    expect(tokenToToken.kyber.quote).toHaveBeenCalledWith(expect.objectContaining({
      feeBps: 50, feeReceiver: FEE,
    }));
    expect(first.feeToken).toBe(TOKEN);
    expect(first.feeAmount).toBe("5000");

    const nativeIn = setup();
    await nativeIn.service.quote("pid_01HASH", {
      ...input,
      tokenIn: NATIVE_EVM,
      tokenOut: TOKEN,
    });
    expect(nativeIn.kyber.quote).toHaveBeenCalledWith(expect.objectContaining({
      feeBps: 50, feeReceiver: FEE,
    }));
  });

  it("maps provider errors to route/busy/unavailable responses", async () => {
    const notFound = setup();
    notFound.kyber.quote.mockRejectedValueOnce(new KyberSwapError("Kyber HTTP 400: route not found", 400, 4008));
    await expect(notFound.service.quote("pid_01HASH", input)).rejects.toBeInstanceOf(BadRequestException);
    const busy = setup();
    busy.kyber.quote.mockRejectedValueOnce(new KyberSwapError("Kyber HTTP 429", 429));
    await expect(busy.service.quote("pid_01HASH", input)).rejects.toThrow(/busy/);
    const down = setup();
    down.kyber.quote.mockRejectedValueOnce(new Error("offline"));
    await expect(down.service.quote("pid_01HASH", input)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
