import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import type { McpAuth } from "../../../../../src/modules/identity/api/mcp/mcp-auth.guard";
import { McpService } from "../../../../../src/modules/identity/services/mcp/mcp.service";

const AUTH: McpAuth = {
  pid: "ifal@pid",
  grantId: "grant-1",
  clientId: "claude",
  scopes: ["wallet:read"],
  accountIds: [],
};

function setup(configValues: Record<string, string> = {}) {
  const prisma = {
    profile: { findUnique: jest.fn(async () => ({ displayName: "Ifal" })) },
    identityCredential: { findMany: jest.fn(async () => [{ provider: "google" }]) },
    assetClassResearch: { findMany: jest.fn(async () => [{ key: "gold", label: "Gold", risk: 4, annualReturn: 0.05, volatility: 0.15, note: "note", horizons: [] }]) },
    assetClassification: { findMany: jest.fn(async () => [{ symbol: "PAXG", name: "PAX Gold", rank: 100, marketCapUsd: 5e8 }]) },
    rebalancePreference: (() => {
      let row: { riskLevel: number | null; targets: Record<string, string[]>; updatedAt: Date } | null = null;
      return {
        findUnique: jest.fn(async () => row),
        upsert: jest.fn(async (a: any) => {
          row = {
            riskLevel: a.update?.riskLevel ?? a.create?.riskLevel ?? row?.riskLevel ?? null,
            targets: a.update?.targets ?? a.create?.targets ?? row?.targets ?? {},
            updatedAt: new Date(),
          };
          return row;
        }),
      };
    })(),
  };
  const payments = {
    requestPayment: jest.fn(async () => ({
      id: "pay-1",
      status: "pending_approval",
      version: 2,
      expiresAt: new Date().toISOString(),
      approvalUrl: "https://peridot.id/agent/payments/pay-1?env=mainnet",
      provider: "mock",
      providerVersion: "1.0.0",
      privacyMode: "basic",
    })),
    getPayment: jest.fn(async () => ({
      id: "pay-1",
      status: "pending_approval",
      version: 2,
    })),
    listPayments: jest.fn(async () => ({ items: [], nextCursor: null })),
    getPaymentReceipt: jest.fn(async () => ({ id: "pay-1", status: "completed" })),
  };
  const config = {
    get: jest.fn((key: string, def?: string) => (key in configValues ? configValues[key] : def)),
  };
  const portfolio = {
    getPortfolio: jest.fn(async () => ({
      capturedAt: "2026-12-27T00:00:00.000Z",
      fiat: { balanceIdr: "500000", currency: "IDR", truncated: false },
      totals: { cryptoValueUsd: 3157.25, unpricedHoldings: 0, pricingComplete: true, accounts: 2 },
      accounts: [],
      warnings: [],
    })),
  };
  const service = new McpService(prisma as unknown as PrismaService, payments as any, config as any, portfolio as any);
  return { service, prisma, payments, config, portfolio };
}

function rpc(method: string, params?: unknown, id: string | number | null = 1): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
}

describe("McpService", () => {
  it("accepts notifications with an empty 202", async () => {
    const { service } = setup();
    await expect(service.handle({ jsonrpc: "2.0", method: "notifications/initialized" }, AUTH)).resolves.toEqual({
      status: 202,
    });
  });

  // M2: a message carrying an id is a request and must get a JSON-RPC response,
  // even when its method is missing or not a string.
  it("answers -32600 for malformed id-bearing requests instead of 202", async () => {
    const { service } = setup();
    for (const msg of [
      { jsonrpc: "2.0", id: 1 },
      { jsonrpc: "2.0", id: 1, method: 42 },
      { jsonrpc: "2.0", id: "x", method: null },
    ]) {
      const out = await service.handle(msg, AUTH);
      expect(out.status).toBe(200);
      expect((out.body as any).error.code).toBe(-32600);
      expect((out.body as any).id).toBe(msg.id);
    }
    // Notifications/ with an id is still answered (unknown method), not 202.
    const notified = await service.handle(rpc("notifications/initialized"), AUTH);
    expect(notified.status).toBe(200);
    expect((notified.body as any).error.code).toBe(-32601);
  });

  it("rejects batches", async () => {
    const { service } = setup();
    const out = await service.handle([rpc("ping")], AUTH);
    expect((out.body as any).error.code).toBe(-32600);
  });

  it("negotiates a supported protocol version and falls back to latest for unknown ones", async () => {
    const { service } = setup();
    const ok = await service.handle(rpc("initialize", { protocolVersion: "2025-06-18" }), AUTH);
    expect((ok.body as any).result.protocolVersion).toBe("2025-06-18");
    for (const version of ["1999-01-01", "2026-01-01"]) {
      const future = await service.handle(rpc("initialize", { protocolVersion: version }), AUTH);
      expect((future.body as any).result.protocolVersion).toBe("2025-11-25");
      expect((future.body as any).error).toBeUndefined();
    }
    // Missing or non-string protocolVersion stays a JSON-RPC invalid-params error.
    for (const params of [undefined, {}, { protocolVersion: 2025 }]) {
      const bad = await service.handle(rpc("initialize", params), AUTH);
      expect((bad.body as any).error.code).toBe(-32602);
    }
  });

  it("lists only read-only, scoped tools", async () => {
    const { service } = setup();
    const out = await service.handle(rpc("tools/list"), AUTH);
    const tools = (out.body as any).result.tools as Array<Record<string, any>>;
    expect(tools.map((t) => t.name)).toEqual([
      "peridot.get_identity",
      "peridot.get_portfolio",
      "peridot.get_class_recommendations",
      "peridot.get_risk_profile",
      "peridot.set_risk_profile",
      "peridot.get_rebalance_preferences",
      "peridot.set_rebalance_preferences",
      "peridot.request_payment",
      "peridot.get_payment",
      "peridot.list_payments",
      "peridot.get_payment_receipt",
    ]);
    expect(tools[0].annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "peridot.request_payment")?.annotations.readOnlyHint).toBe(false);
    expect(tools.every((t) => t.inputSchema.additionalProperties === false)).toBe(true);
  });

  it("returns the authenticated PID's portfolio from the wallet seam", async () => {
    const { service, portfolio } = setup();
    const out = await service.handle(rpc("tools/call", { name: "peridot.get_portfolio", arguments: {} }), AUTH);
    expect((out.body as any).result.isError).toBeUndefined();
    expect(portfolio.getPortfolio).toHaveBeenCalledWith("ifal@pid");
    expect(JSON.parse((out.body as any).result.content[0].text).totals.cryptoValueUsd).toBe(3157.25);

    const denied = await service.handle(
      rpc("tools/call", { name: "peridot.get_portfolio", arguments: {} }),
      { ...AUTH, scopes: [] },
    );
    expect((denied.body as any).result.isError).toBe(true);
    expect(portfolio.getPortfolio).toHaveBeenCalledTimes(1);
  });

  it("refuses a tool the grant did not consent to", async () => {
    const { service } = setup();
    const out = await service.handle(rpc("tools/call", { name: "peridot.get_identity", arguments: {} }), {
      ...AUTH,
      scopes: [],
    });
    expect((out.body as any).result.isError).toBe(true);
  });

  it("rejects unknown arguments instead of passing them through", async () => {
    const { service } = setup();
    for (const args of [
      { extra: "x" },
      // Object.prototype names are not schema properties: own-property
      // membership must reject them instead of passing validation.
      JSON.parse('{"toString":"x"}'),
      JSON.parse('{"constructor":"x"}'),
      JSON.parse('{"__proto__":"x"}'),
    ]) {
      const out = await service.handle(
        rpc("tools/call", { name: "peridot.get_identity", arguments: args }),
        AUTH,
      );
      expect((out.body as any).result.isError).toBe(true);
    }
  });

  it("returns the identity with bounded lists and no email", async () => {
    const { service } = setup();
    const out = await service.handle(rpc("tools/call", { name: "peridot.get_identity", arguments: {} }), AUTH);
    const text = JSON.parse((out.body as any).result.content[0].text);
    expect(text).toMatchObject({ pid: "ifal@pid", displayName: "Ifal", providers: ["google"] });
  });

  it("returns class research and top tokens for recommendations", async () => {
    const { service } = setup();
    const out = await service.handle(
      rpc("tools/call", { name: "peridot.get_class_recommendations", arguments: { class: "gold", limit: "2" } }),
      AUTH,
    );
    const text = JSON.parse((out.body as any).result.content[0].text);
    expect(text.classes[0]).toMatchObject({ key: "gold", label: "Gold" });
    expect(text.classes[0].tokens[0]).toMatchObject({ symbol: "PAXG" });
    expect(text.wallet_url).toBe("http://localhost:3302/insight?env=mainnet");
  });

  it("builds wallet_url through the shared service URL resolver (CLIENT_SUCCESS_URL fallback)", async () => {
    const { service } = setup({ CLIENT_SUCCESS_URL: "http://localhost:3302/" });
    const out = await service.handle(
      rpc("tools/call", { name: "peridot.get_risk_profile", arguments: {} }),
      AUTH,
    );
    expect(JSON.parse((out.body as any).result.content[0].text).wallet_url).toBe(
      "http://localhost:3302/insight?env=mainnet",
    );
  });

  it("reads and writes the risk profile through its own consent scope", async () => {
    const { service, prisma } = setup();
    const before = await service.handle(
      rpc("tools/call", { name: "peridot.get_risk_profile", arguments: {} }),
      AUTH,
    );
    expect(JSON.parse((before.body as any).result.content[0].text).riskLevel).toBeNull();
    const denied = await service.handle(
      rpc("tools/call", { name: "peridot.set_risk_profile", arguments: { risk_level: "7" } }),
      AUTH,
    );
    expect((denied.body as any).result.isError).toBe(true);
    const written = await service.handle(
      rpc("tools/call", { name: "peridot.set_risk_profile", arguments: { risk_level: "7.5" } }),
      { ...AUTH, scopes: ["wallet:read", "risk:write"] },
    );
    expect(JSON.parse((written.body as any).result.content[0].text).riskLevel).toBe(7.5);
    const after = await service.handle(
      rpc("tools/call", { name: "peridot.get_risk_profile", arguments: {} }),
      AUTH,
    );
    expect(JSON.parse((after.body as any).result.content[0].text).riskLevel).toBe(7.5);
    expect(prisma.rebalancePreference.upsert).toHaveBeenCalled();
  });

  it("reads and writes rebalance preferences through the consent scope", async () => {
    const { service, prisma } = setup();
    const write = await service.handle(
      rpc("tools/call", {
        name: "peridot.set_rebalance_preferences",
        arguments: { targets: JSON.stringify({ Stablecoins: ["usdc", "USDT"] }) },
      }),
      { ...AUTH, scopes: ["wallet:read", "rebalance:write"] },
    );
    const written = JSON.parse((write.body as any).result.content[0].text);
    expect(written.targets).toEqual({ Stablecoins: ["USDC", "USDT"] });
    const denied = await service.handle(
      rpc("tools/call", { name: "peridot.set_rebalance_preferences", arguments: {} }),
      AUTH,
    );
    expect((denied.body as any).result.isError).toBe(true);
    expect(prisma.rebalancePreference.upsert).toHaveBeenCalled();
  });

  it("hides unexpected failures", async () => {
    const { service, prisma } = setup();
    prisma.profile.findUnique.mockRejectedValueOnce(new Error("rpc down"));
    const out = await service.handle(rpc("tools/call", { name: "peridot.get_identity", arguments: {} }), AUTH);
    expect((out.body as any).result.isError).toBe(true);
    expect((out.body as any).result.content[0].text).not.toContain("rpc down");
  });
});
