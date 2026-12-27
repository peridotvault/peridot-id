// HTTP-level MCP authorization regressions: every declared tool loses access
// for a deleted/missing/suspended identity (M1), a deregistered client is
// rejected (M3), and the testnet stack answers a non-disclosing 404 (M2).
import { NestExpressApplication } from "@nestjs/platform-express";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { sign } from "jsonwebtoken";
import request from "supertest";
import { McpController } from "../../../../../src/modules/identity/api/mcp/mcp.controller";
import { McpAuthGuard } from "../../../../../src/modules/identity/api/mcp/mcp-auth.guard";
import { McpService } from "../../../../../src/modules/identity/services/mcp/mcp.service";
import { MCP_TOOLS } from "../../../../../src/modules/identity/services/mcp/mcp-tools";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { JWT_ISSUER } from "../../../../../src/shared/app-config";
import { AGENT_PAYMENTS_PORT } from "../../../../../src/shared/agent-payments";
import { WALLET_PORTFOLIO_PORT } from "../../../../../src/shared/portfolio";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";

const SECRET = "mcp-http-test-secret";
const RESOURCE = "https://api.peridot.id/mcp";
const PID = "ifal@pid";
const GRANT = "11111111-1111-4111-8111-111111111111";
const PAYMENT_ID = "22222222-2222-4222-8222-222222222222";
const ALL_SCOPES = ["wallet:read", "payments:read", "payments:request", "rebalance:write", "risk:write"];

const REQUEST_ARGS = {
  idempotencyKey: "idem-key-0001",
  sourceRef: "33333333-3333-4333-8333-333333333333",
  sourceChain: "eip155:56",
  sourceAsset: "eip155:56/slip44:60",
  amount: "1000000000000000000",
  amountMode: "exact_in",
  destinationChain: "eip155:56",
  destinationAsset: "eip155:56/slip44:60",
  recipient: `0x${"b".repeat(40)}`,
  purpose: "Pay for RPC credits",
  privacyMode: "basic",
  expiresInSeconds: "600",
};

const TOOL_ARGS: Record<string, Record<string, string>> = {
  "peridot.get_identity": {},
  "peridot.get_portfolio": {},
  "peridot.get_class_recommendations": {},
  "peridot.get_risk_profile": {},
  "peridot.set_risk_profile": { risk_level: "7" },
  "peridot.get_rebalance_preferences": {},
  "peridot.set_rebalance_preferences": {},
  "peridot.request_payment": REQUEST_ARGS,
  "peridot.get_payment": { id: PAYMENT_ID },
  "peridot.list_payments": {},
  "peridot.get_payment_receipt": { id: PAYMENT_ID },
};

function accessToken(): string {
  return sign(
    {
      sub: PID,
      type: "access",
      grantId: GRANT,
      clientId: "claude",
      scope: ALL_SCOPES.join(" "),
      accounts: [],
    },
    SECRET,
    { issuer: JWT_ISSUER, audience: RESOURCE, expiresIn: "10m" },
  );
}

function rpc(name: string, args: Record<string, string>) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

async function createApp(state: {
  network?: "mainnet" | "testnet";
  identityStatus?: string | null;
  clientEnabled?: boolean;
}) {
  const identity = state.identityStatus === undefined ? "active" : state.identityStatus;
  const flags = { clientEnabled: state.clientEnabled ?? true };
  const prisma = {
    mcpOAuthGrant: {
      findFirst: jest.fn(async () => ({
        id: GRANT,
        lastUsedAt: new Date(),
        scopes: ALL_SCOPES,
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    identity: {
      findUnique: jest.fn(async () => (identity === null ? null : { status: identity })),
    },
    profile: { findUnique: jest.fn(async () => ({ displayName: "Ifal" })) },
    identityCredential: { findMany: jest.fn(async () => [{ provider: "google" }]) },
    rebalancePreference: {
      findUnique: jest.fn(async () => null),
      upsert: jest.fn(async ({ create, update }: any) => ({
        riskLevel: update?.riskLevel ?? create?.riskLevel ?? null,
        targets: update?.targets ?? create?.targets ?? {},
        updatedAt: new Date(),
      })),
    },
    assetClassResearch: { findMany: jest.fn(async () => []) },
    assetClassification: { findMany: jest.fn(async () => []) },
  };
  const payments = {
    requestPayment: jest.fn(async () => ({
      id: PAYMENT_ID,
      status: "pending_approval",
      version: 2,
      expiresAt: "2026-12-20T12:10:00.000Z",
      approvalUrl: `https://peridot.id/agent/payments/${PAYMENT_ID}?env=mainnet`,
      provider: "mock",
      providerVersion: "1.0.0",
      privacyMode: "basic",
    })),
    getPayment: jest.fn(async () => ({ id: PAYMENT_ID, status: "pending_approval", version: 2 })),
    listPayments: jest.fn(async () => ({ items: [], nextCursor: null })),
    getPaymentReceipt: jest.fn(async () => ({ id: PAYMENT_ID, status: "completed" })),
  };
  const config = {
    get: (key: string, def?: unknown) => {
      if (key === "PID_NETWORK") return state.network ?? "mainnet";
      return def;
    },
    getOrThrow: (key: string) => {
      if (key === "JWT_ACCESS_SECRET") return SECRET;
      throw new Error(`missing ${key}`);
    },
  };
  const oauth = {
    resourceUrl: () => RESOURCE,
    isClientEnabled: () => flags.clientEnabled,
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [McpController],
    providers: [
      McpAuthGuard,
      McpService,
      { provide: PrismaService, useValue: prisma },
      { provide: ConfigService, useValue: config },
      { provide: OAuthService, useValue: oauth },
      { provide: AGENT_PAYMENTS_PORT, useValue: payments },
      {
        provide: WALLET_PORTFOLIO_PORT,
        useValue: {
          getPortfolio: jest.fn(async () => ({
            capturedAt: "2026-12-27T00:00:00.000Z",
            fiat: null,
            totals: { cryptoValueUsd: 0, unpricedHoldings: 0, pricingComplete: true, accounts: 0 },
            accounts: [],
            warnings: [],
          })),
        },
      },
    ],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await app.init();
  return { app, payments, prisma, flags };
}

describe("MCP HTTP authorization hardening", () => {
  it("M1: rejects every one of the declared tools for a deleted/missing/suspended identity", async () => {
    expect(MCP_TOOLS.map((t) => t.name).sort()).toEqual(Object.keys(TOOL_ARGS).sort());
    for (const identityStatus of ["deleted", "suspended", null] as const) {
      const { app, payments } = await createApp({ identityStatus });
      try {
        for (const tool of MCP_TOOLS) {
          const res = await request(app.getHttpServer())
            .post("/mcp")
            .set("Authorization", `Bearer ${accessToken()}`)
            .set("Accept", "application/json")
            .send(rpc(tool.name, TOOL_ARGS[tool.name]));
          expect(res.status).toBe(401);
          expect(res.body.error).toBe("invalid_token");
        }
        expect(payments.requestPayment).not.toHaveBeenCalled();
        expect(payments.getPayment).not.toHaveBeenCalled();
        expect(payments.listPayments).not.toHaveBeenCalled();
        expect(payments.getPaymentReceipt).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    }
  });

  it("M1: an active identity still runs all declared tools", async () => {
    const { app, payments } = await createApp({});
    try {
      for (const tool of MCP_TOOLS) {
        const res = await request(app.getHttpServer())
          .post("/mcp")
          .set("Authorization", `Bearer ${accessToken()}`)
          .set("Accept", "application/json")
          .send(rpc(tool.name, TOOL_ARGS[tool.name]));
        expect(res.status).toBe(200);
        expect(res.body.result?.isError).not.toBe(true);
      }
      expect(payments.requestPayment).toHaveBeenCalled();
      expect(payments.getPaymentReceipt).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("M3: rejects an existing access token once its client is no longer registered", async () => {
    const { app, flags } = await createApp({});
    try {
      const ok = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", `Bearer ${accessToken()}`)
        .set("Accept", "application/json")
        .send(rpc("peridot.get_identity", {}));
      expect(ok.status).toBe(200);

      // Simulate config reload with the client removed / MCP_OAUTH_CLIENTS=[].
      flags.clientEnabled = false;
      const denied = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", `Bearer ${accessToken()}`)
        .set("Accept", "application/json")
        .send(rpc("peridot.get_identity", {}));
      expect(denied.status).toBe(401);
      expect(denied.body.error).toBe("invalid_token");

      // Re-registering the client restores an unaffected still-active grant.
      flags.clientEnabled = true;
      const restored = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", `Bearer ${accessToken()}`)
        .set("Accept", "application/json")
        .send(rpc("peridot.get_identity", {}));
      expect(restored.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("M2: the testnet stack answers a non-disclosing 404 on /mcp without auth hints", async () => {
    const { app } = await createApp({ network: "testnet" });
    try {
      const withToken = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", `Bearer ${accessToken()}`)
        .set("Accept", "application/json")
        .send(rpc("peridot.get_identity", {}));
      expect(withToken.status).toBe(404);
      expect(withToken.body.message).toBe("Not found");
      expect(withToken.headers["www-authenticate"]).toBeUndefined();

      const withoutToken = await request(app.getHttpServer()).post("/mcp").send(rpc("peridot.get_identity", {}));
      expect(withoutToken.status).toBe(404);
      expect(withoutToken.headers["www-authenticate"]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("answers GET and DELETE with 405 and Allow: POST", async () => {
    const { app } = await createApp({});
    try {
      for (const method of ["get", "delete"] as const) {
        const res = await request(app.getHttpServer())[method]("/mcp");
        expect(res.status).toBe(405);
        expect(res.headers.allow).toBe("POST");
        expect(res.body.error).toBe("method_not_allowed");
      }
    } finally {
      await app.close();
    }
  });

  it("validates Content-Type, Accept and MCP-Protocol-Version on POST /mcp", async () => {
    const { app } = await createApp({});
    try {
      const auth = `Bearer ${accessToken()}`;
      const body = rpc("peridot.get_identity", {});

      const wrongType = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", auth)
        .set("Accept", "application/json")
        .set("Content-Type", "text/plain")
        .send("{}");
      expect(wrongType.status).toBe(415);
      expect(wrongType.body.error).toBe("unsupported_media_type");

      const noAccept = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", auth)
        .send(body);
      expect(noAccept.status).toBe(406);
      expect(noAccept.body.error).toBe("not_acceptable");

      const badAccept = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", auth)
        .set("Accept", "text/html")
        .send(body);
      expect(badAccept.status).toBe(406);

      for (const accept of ["application/json", "application/*", "*/*", "text/html, application/json;q=0.9"]) {
        const ok = await request(app.getHttpServer())
          .post("/mcp")
          .set("Authorization", auth)
          .set("Accept", accept)
          .send(body);
        expect(ok.status).toBe(200);
      }

      const badVersion = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", auth)
        .set("Accept", "application/json")
        .set("MCP-Protocol-Version", "1999-01-01")
        .send(body);
      expect(badVersion.status).toBe(400);
      expect(badVersion.body.error).toBe("unsupported_protocol_version");

      // initialize against a future version negotiates down to the latest supported.
      const future = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", auth)
        .set("Accept", "application/json")
        .send({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2026-01-01" },
        });
      expect(future.status).toBe(200);
      expect(future.body.result.protocolVersion).toBe("2025-11-25");

      // Malformed id-bearing request gets -32600, not HTTP 202.
      const malformed = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", auth)
        .set("Accept", "application/json")
        .send({ jsonrpc: "2.0", id: 1 });
      expect(malformed.status).toBe(200);
      expect(malformed.body.error.code).toBe(-32600);
    } finally {
      await app.close();
    }
  });

  it("emits resource_link only for protocol >= 2025-06-18; defaults to 2025-03-26", async () => {
    const { app } = await createApp({});
    try {
      const auth = `Bearer ${accessToken()}`;
      const requestPayment = async (version?: string) => {
        const req = request(app.getHttpServer())
          .post("/mcp")
          .set("Authorization", auth)
          .set("Accept", "application/json");
        if (version) req.set("MCP-Protocol-Version", version);
        return req.send(rpc("peridot.request_payment", REQUEST_ARGS));
      };

      for (const version of [undefined, "2025-03-26"]) {
        const res = await requestPayment(version);
        expect(res.status).toBe(200);
        const content = res.body.result.content as Array<Record<string, unknown>>;
        expect(content.some((c) => c.type === "text" && String(c.text).startsWith("[Approve now]("))).toBe(true);
        expect(content.some((c) => c.type === "resource_link")).toBe(false);
      }

      for (const version of ["2025-06-18", "2025-11-25"]) {
        const res = await requestPayment(version);
        expect(res.status).toBe(200);
        const content = res.body.result.content as Array<Record<string, unknown>>;
        const link = content.find((c) => c.type === "resource_link");
        expect(link).toMatchObject({
          uri: `https://peridot.id/agent/payments/${PAYMENT_ID}?env=mainnet`,
          name: "Approve now",
        });
      }
    } finally {
      await app.close();
    }
  });

  it("accepts lowercase bearer scheme over HTTP", async () => {
    const { app } = await createApp({});
    try {
      const res = await request(app.getHttpServer())
        .post("/mcp")
        .set("Authorization", `bearer ${accessToken()}`)
        .set("Accept", "application/json")
        .send(rpc("peridot.get_identity", {}));
      expect(res.status).toBe(200);
    } finally {
      await app.close();
    }
  });
});
