import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { MarketService } from "../../../../src/modules/money/services/market/market.service";
import { MarketHistoryQuery, MarketQuotesQuery } from "../../../../src/modules/money/schemas/market/market.dto";
import { CoinGeckoProvider } from "../../../../src/integrations/market/coingecko-provider";
import { FiatActivityRepository } from "../../../../src/modules/money/repositories/fiat/fiat-activity.repository";

const quote = (asset = "coin:sol") => ({ asset, priceUsd: 100, source: "test", observedAt: Date.now(), stale: false });
function setup() {
  const cache = new Map<string, any>();
  const points = new Map<string, [number, number][]>();
  const repo = {
    get: jest.fn(async (key: string) => cache.get(key) ?? null),
    put: jest.fn(async (key: string, value: unknown, at: number) => { cache.set(key, { value, at }); }),
    points: jest.fn(async (asset: string, resolution: number, from: number, to: number) => (points.get(`${asset}:${resolution}`) ?? []).filter(([t]) => t >= from && t <= to)),
    savePoints: jest.fn(async (asset: string, resolution: number, _source: string, fresh: [number, number][]) => {
      const key = `${asset}:${resolution}`;
      points.set(key, [...new Map([...(points.get(key) ?? []), ...fresh])].sort((a, b) => a[0] - b[0]));
    }),
  };
  const provider = { name: "test", quotes: jest.fn(async (assets: string[]) => assets.map(quote)), history: jest.fn(async (_asset: string, from: number, to: number): Promise<[number, number][]> => [[from + 1, 100], [to, 120]]) };
  return { service: new MarketService(repo as any, provider), repo, provider, cache, points };
}
test("shared quote requests coalesce and survive a new API instance", async () => {
  const { service, repo, provider } = setup();
  const [a, b] = await Promise.all([service.quotes(["coin:sol"]), service.quotes(["coin:sol"])]);
  expect(a.quotes).toEqual(b.quotes); expect(provider.quotes).toHaveBeenCalledTimes(1);
  await new MarketService(repo as any, provider).quotes(["coin:sol"]);
  expect(provider.quotes).toHaveBeenCalledTimes(1);
});
test("stale quotes return immediately and provider failure never renews observation time", async () => {
  const { service, cache, provider, repo } = setup();
  const at = Date.now() - 600_000;
  cache.set("quote:coin:sol", { at, value: { ...quote(), observedAt: at } });
  provider.quotes.mockRejectedValue(new Error("429"));
  const response = await service.quotes(["coin:sol"]);
  expect(response.quotes[0]).toMatchObject({ stale: true, observedAt: at });
  await new Promise((r) => setImmediate(r));
  expect(repo.put).not.toHaveBeenCalled();
});
test("cold provider outage is unavailable, never a fabricated zero", async () => {
  const { service, provider } = setup(); provider.quotes.mockRejectedValue(new Error("offline"));
  await expect(service.quotes(["coin:sol"])).rejects.toThrow("unavailable");
});
test("history refresh fetches a correction overlap and preserves the archive", async () => {
  const { service, points, provider } = setup();
  const now = Date.now(), hour = 3_600_000;
  points.set(`coin:sol:${hour}`, [[now - 7 * 86_400_000 + hour, 1], [now - hour, 2]]);
  const result = await service.history("coin:sol", 7);
  expect(provider.history.mock.calls[0][1]).toBeGreaterThan(now - 4 * hour);
  expect(result.prices[0][1]).toBe(1); expect(result.stale).toBe(false);
});
test("untrusted market query is bounded and cannot select a host or unbounded history", async () => {
  expect((await validate(plainToInstance(MarketQuotesQuery, { assets: "coin:sol,coin:eth" }))).length).toBe(0);
  for (const q of [{ assets: "https://internal" }, { assets: Array(31).fill("coin:sol") }]) expect((await validate(plainToInstance(MarketQuotesQuery, q))).length).toBeGreaterThan(0);
  expect((await validate(plainToInstance(MarketHistoryQuery, { asset: "coin:sol", days: 366 }))).length).toBeGreaterThan(0);
});
test("provider rejects bad prices rather than coercing null to zero", async () => {
  const original = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ solana: { usd: null } }) })) as any;
  try { expect(await new CoinGeckoProvider({ get: () => undefined } as any).quotes(["coin:sol"])).toEqual([]); }
  finally { global.fetch = original; }
});
test("fiat cursor is scoped to the caller and does not trigger journal replay", async () => {
  const db = { fiatLedgerEntry: { findFirst: jest.fn(async () => null), findMany: jest.fn() } };
  expect(await new FiatActivityRepository(db as any).page("alice@pid", 50, "someone-elses-row")).toEqual({ rows: [], nextCursor: null });
  expect(db.fiatLedgerEntry.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "someone-elses-row", pid: "alice@pid" } }));
  expect(db.fiatLedgerEntry.findMany).not.toHaveBeenCalled();
});
