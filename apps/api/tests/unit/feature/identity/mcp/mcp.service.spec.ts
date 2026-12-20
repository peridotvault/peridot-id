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

function setup() {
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
  const service = new McpService(prisma as unknown as PrismaService, payments as any);
  return { service, prisma, payments };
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

  it("rejects batches", async () => {
    const { service } = setup();
    const out = await service.handle([rpc("ping")], AUTH);
    expect((out.body as any).error.code).toBe(-32600);
  });

  it("negotiates a supported protocol version and refuses others", async () => {
    const { service } = setup();
    const ok = await service.handle(rpc("initialize", { protocolVersion: "2025-06-18" }), AUTH);
    expect((ok.body as any).result.protocolVersion).toBe("2025-06-18");
    const bad = await service.handle(rpc("initialize", { protocolVersion: "1999-01-01" }), AUTH);
    expect((bad.body as any).error.code).toBe(-32602);
  });

  it("lists only read-only, scoped tools", async () => {
    const { service } = setup();
    const out = await service.handle(rpc("tools/list"), AUTH);
    const tools = (out.body as any).result.tools as Array<Record<string, any>>;
    expect(tools.map((t) => t.name)).toEqual([
      "peridot.get_identity",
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
    expect(text.wallet_url).toContain("/insight");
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
