import { EVM_MAINNET_CHAINS } from "../../../../prisma/chains-evm";

describe("EVM chain seed data", () => {
  it("has unique numeric chain ids and a symbol per row", () => {
    const ids = EVM_MAINNET_CHAINS.map((chain) => chain.chainId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(EVM_MAINNET_CHAINS.length).toBeGreaterThan(0);
    expect(EVM_MAINNET_CHAINS.length).toBeLessThanOrEqual(20);
    for (const chain of EVM_MAINNET_CHAINS) {
      expect(chain.chainId).toMatch(/^\d{1,12}$/);
      expect(chain.nativeSymbol).toMatch(/^[A-Z0-9._-]{1,12}$/);
      expect(chain.logoUrl === null || chain.logoUrl.startsWith("https://")).toBe(true);
    }
  });
});
