import { EvmRpc } from "@peridotvault/pid-evm";
import { formatUnits, WalletPortfolioService } from "../../../../../src/modules/money/services/wallet/portfolio.service";

jest.mock("@peridotvault/pid-evm", () => {
  const actual = jest.requireActual("@peridotvault/pid-evm");
  return {
    ...actual,
    EvmRpc: jest.fn().mockImplementation(() => ({
      getBalance: jest.fn(async () => 1_000_000_000_000_000_000n),
    })),
  };
});

const SOL_CHAIN = {
  id: "c-sol",
  namespace: "solana",
  reference: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  name: "Solana",
  nativeSymbol: "SOL",
  decimals: 9,
  rpcUrls: ["https://sol.example"],
  isTestnet: false,
  isActive: true,
};
const EVM_CHAIN = {
  id: "c-evm",
  namespace: "eip155",
  reference: "1",
  name: "Ethereum",
  nativeSymbol: "ETH",
  decimals: 18,
  rpcUrls: ["https://eth.example"],
  isTestnet: false,
  isActive: true,
};

function setup(overrides: {
  solAssets?: any;
  evmTokens?: any[];
  quotes?: any;
  fiatBalance?: any;
  chainAccounts?: any[];
} = {}) {
  const prisma = {
    chainAccount: {
      findMany: jest.fn(async () =>
        overrides.chainAccounts ?? [
          { id: "ca-1", address: "So1anaAddr", accountType: "smart_account", chain: SOL_CHAIN },
          { id: "ca-2", address: "0xAbC", accountType: "smart_account", chain: EVM_CHAIN },
        ]),
    },
    identityCredential: { findMany: jest.fn(async () => []) },
    chain: { findMany: jest.fn(async () => [SOL_CHAIN, EVM_CHAIN]) },
  };
  const wallet = {
    solanaAssets: jest.fn(async () =>
      overrides.solAssets ?? {
        balance: 1_500_000_000,
        tokens: [
          { mint: "MintUSDC", amount: "2500000", decimals: 6, account: "ata-1" },
          { mint: "ZeroMint", amount: "0", decimals: 6, account: "ata-2" },
        ],
      }),
  };
  const market = {
    walletTokens: jest.fn(async () =>
      overrides.evmTokens ?? [
        { token: "0xToken", symbol: "TKN", name: "Token", decimals: 18, amount: "3000000000000000000", priceUsd: 2, image: null },
      ]),
    quotes: jest.fn(async () => {
      if (overrides.quotes === "throw") throw new Error("market down");
      return {
        quotes: overrides.quotes ?? [
          { asset: "coin:sol", priceUsd: 100, symbol: "SOL" },
          { asset: "solana:MintUSDC", priceUsd: 0.5, symbol: "USDC", name: "USD Coin" },
          { asset: "coin:eth", priceUsd: 3000, symbol: "ETH" },
        ],
        missing: [],
      };
    }),
  };
  const fiat = {
    balance: jest.fn(async () => overrides.fiatBalance ?? { balanceIdr: "500000", currency: "IDR", truncated: false }),
  };
  const chains = { rpcUrlFor: jest.fn(() => "https://eth.example") };
  const service = new WalletPortfolioService(
    prisma as any,
    chains as any,
    wallet as any,
    market as any,
    fiat as any,
  );
  return { service, prisma, wallet, market, fiat, chains };
}

describe("WalletPortfolioService", () => {
  it("formats base units exactly", () => {
    expect(formatUnits("1500000000", 9)).toBe("1.5");
    expect(formatUnits("2500000", 6)).toBe("2.5");
    expect(formatUnits("1000000000000000000", 18)).toBe("1");
    expect(formatUnits("0", 18)).toBe("0");
    expect(formatUnits("1", 0)).toBe("1");
  });

  it("reads Solana and EVM balances, prices them, and reports fiat balance", async () => {
    const { service, wallet, market, fiat } = setup();
    const view = await service.getPortfolio("ifal@pid");
    expect(wallet.solanaAssets).toHaveBeenCalledWith("So1anaAddr", SOL_CHAIN.reference);
    expect(market.walletTokens).toHaveBeenCalledWith("0xAbC", "1");
    expect(fiat.balance).toHaveBeenCalledWith("ifal@pid");
    expect(view.fiat).toEqual({ balanceIdr: "500000", currency: "IDR", truncated: false });
    expect(view.totals).toEqual({ cryptoValueUsd: 3157.25, unpricedHoldings: 0, pricingComplete: true, accounts: 2 });
    expect(view.accounts).toHaveLength(2);
    const sol = view.accounts.find((a) => a.namespace === "solana")!;
    expect(sol.native).toMatchObject({ symbol: "SOL", amount: "1.5", priceUsd: 100, valueUsd: 150 });
    expect(sol.tokens).toEqual([
      {
        symbol: "USDC",
        name: "USD Coin",
        mint: "MintUSDC",
        decimals: 6,
        amount: "2.5",
        priceUsd: 0.5,
        valueUsd: 1.25,
      },
    ]);
    const evm = view.accounts.find((a) => a.namespace === "eip155")!;
    expect(evm.native).toMatchObject({ symbol: "ETH", amount: "1", priceUsd: 3000, valueUsd: 3000 });
    expect(evm.tokens[0]).toMatchObject({ contract: "0xtoken", symbol: "TKN", amount: "3", priceUsd: 2, valueUsd: 6 });
    // Addresses/keys never leave the service.
    expect(JSON.stringify(view)).not.toMatch(/So1anaAddr|0xAbC/);
    expect(EvmRpc).toHaveBeenCalledWith(EVM_CHAIN.rpcUrls);
  });

  it("returns exact amounts with warnings when pricing or a chain read is unavailable", async () => {
    const { service } = setup({ quotes: "throw" });
    const unpriced = await service.getPortfolio("ifal@pid");
    expect(unpriced.totals.pricingComplete).toBe(false);
    expect(unpriced.totals.unpricedHoldings).toBe(3);
    expect(unpriced.totals.cryptoValueUsd).toBe(6);
    const sol = unpriced.accounts.find((a) => a.namespace === "solana")!;
    expect(sol.native.amount).toBe("1.5");

    const failing = setup({
      chainAccounts: [{ id: "ca-1", address: "So1anaAddr", accountType: "smart_account", chain: SOL_CHAIN }],
    });
    failing.wallet.solanaAssets.mockRejectedValueOnce(new Error("rpc down"));
    failing.fiat.balance.mockRejectedValueOnce(new Error("db down"));
    const view = await failing.service.getPortfolio("ifal@pid");
    expect(view.accounts).toEqual([]);
    expect(view.fiat).toBeNull();
    expect(view.warnings.join(" ")).toMatch(/Solana balances unavailable/);
    expect(view.warnings.join(" ")).toMatch(/Fiat ledger balance unavailable/);
  });

  it("includes linked wallets (credentials) on mainnet chains without duplicating legacy linked rows", async () => {
    const { service, wallet } = setup({
      chainAccounts: [{ id: "ca-1", address: "So1anaAddr", accountType: "linked_address", chain: SOL_CHAIN }],
    });
    (service as any).prisma.identityCredential.findMany = jest.fn(async () => [
      { provider: "solana", providerUserId: "So1anaAddr" },
    ]);
    const view = await service.getPortfolio("ifal@pid");
    expect(wallet.solanaAssets).toHaveBeenCalledTimes(1);
    expect(view.accounts).toHaveLength(1);
    expect(view.accounts[0].kind).toBe("linked_wallet");
  });
});
