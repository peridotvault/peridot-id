import { TokenPreviewService } from "../../../../../src/modules/money/services/admin/token-preview.service";

describe("TokenPreviewService CoinGecko cache (L3)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("evicts the oldest entry past the 500-key cap", async () => {
    const fetchMock = jest.fn(async (url: string) => {
      const addr = String(url).split("/").pop()!;
      return {
        ok: true,
        json: async () => ({
          id: `coin-${addr}`,
          symbol: "T",
          name: "Token",
          platforms: { ethereum: addr },
          detail_platforms: {},
        }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const service = new TokenPreviewService({} as never);
    const lookup = (i: number) =>
      (service as unknown as { coingeckoLookup: (ns: string, ref: string, mint: string) => Promise<unknown> })
        .coingeckoLookup("eip155", "1", "0x" + i.toString(16).padStart(40, "0"));

    for (let i = 1; i <= 501; i++) await lookup(i);
    expect(fetchMock).toHaveBeenCalledTimes(501);
    // Key 501 is still cached.
    await lookup(501);
    expect(fetchMock).toHaveBeenCalledTimes(501);
    // Key 1 was evicted by the cap, so it refetches.
    await lookup(1);
    expect(fetchMock).toHaveBeenCalledTimes(502);
  });
});
