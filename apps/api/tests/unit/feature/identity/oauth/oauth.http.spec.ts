// L2: real HTTP/bootstrap-level OAuth token tests through the actual body
// parser chain (JSON + route-scoped urlencoded), controller and service.
import { NestExpressApplication } from "@nestjs/platform-express";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { createHash } from "node:crypto";
import request from "supertest";
import { installBodyParsers } from "../../../../../src/main";
import { OAuthController, OAuthGrantsController } from "../../../../../src/modules/identity/api/oauth/oauth.controller";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { pkceS256Challenge } from "../../../../../src/modules/identity/services/auth/sso.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CLIENTS = JSON.stringify([{ clientId: "claude", name: "Claude", redirectUris: [REDIRECT] }]);
const RESOURCE = "https://api.peridot.id/mcp";
const VERIFIER = "a".repeat(43) + "b".repeat(10);
const CHALLENGE = pkceS256Challenge(VERIFIER);
const CODE = "one-time-code";

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Minimal in-memory Prisma double for the OAuth tables the token flow touches. */
function fakePrisma() {
  let seq = 0;
  const codes = new Map<string, any>();
  const grants = new Map<string, any>();
  const refresh = new Map<string, any>();
  const db: any = {
    identity: {
      findUnique: async () => ({ status: "active" }),
    },
    mcpOAuthCode: {
      findUnique: async ({ where }: any) => {
        const row = codes.get(where.codeHash);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: any) => {
        const row = codes.get([...codes.keys()].find((k) => codes.get(k).id === where.id) as string);
        if (!row || row.consumedAt || !(row.expiresAt > new Date())) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      create: async ({ data }: any) => {
        seq += 1;
        const row = { id: `code-${seq}`, consumedAt: null, ...data };
        codes.set(row.codeHash, row);
        return row;
      },
    },
    mcpOAuthGrant: {
      create: async ({ data }: any) => {
        seq += 1;
        const row = { id: `grant-${seq}`, status: "active", ...data };
        grants.set(row.id, row);
        return row;
      },
      findFirst: async ({ where }: any) => {
        return [...grants.values()].find((g) => g.id === where.id && g.status === where.status) ?? null;
      },
      update: async ({ where, data }: any) => {
        const row = grants.get(where.id);
        if (row) Object.assign(row, data);
        return row;
      },
      findUnique: async ({ where }: any) => grants.get(where.id) ?? null,
    },
    mcpOAuthRefreshToken: {
      create: async ({ data }: any) => {
        seq += 1;
        const row = { id: `rt-${seq}`, rotatedAt: null, revokedAt: null, ...data };
        refresh.set(row.tokenHash, row);
        return row;
      },
      findUnique: async ({ where }: any) => {
        const row = refresh.get(where.tokenHash);
        if (!row) return null;
        return { ...row, grant: { ...grants.get(row.grantId) } };
      },
      updateMany: async ({ where, data }: any) => {
        const row = refresh.get([...refresh.keys()].find((k) => refresh.get(k).id === where.id) as string);
        if (!row || row.rotatedAt || row.revokedAt) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    $executeRaw: async () => 1,
    $transaction: async (fn: (tx: any) => any) => fn(db),
  };
  const seedCode = (overrides: Record<string, unknown> = {}) => {
    codes.set(hash(CODE), {
      id: "code-1",
      codeHash: hash(CODE),
      pid: "ifal@pid",
      clientId: "claude",
      redirectUri: REDIRECT,
      resource: RESOURCE,
      scopes: ["wallet:read", "risk:write"],
      accountIds: ["acc-1"],
      codeChallenge: CHALLENGE,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
      ...overrides,
    });
  };
  return { db, codes, grants, refresh, seedCode };
}

async function createApp(network: "mainnet" | "testnet" = "mainnet") {
  const fake = fakePrisma();
  const config = {
    get: (key: string, def?: unknown) => {
      if (key === "MCP_OAUTH_CLIENTS") return CLIENTS;
      if (key === "API_URL") return "https://api.peridot.id";
      if (key === "WALLET_URL") return "https://peridot.id";
      if (key === "PID_NETWORK") return network;
      return def;
    },
    getOrThrow: (key: string) => {
      if (key === "JWT_ACCESS_SECRET") return "access-secret";
      throw new Error(`missing ${key}`);
    },
  };
  const jwt = { signAsync: jest.fn(async () => "signed.access.jwt") };
  const moduleRef = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 1000 }])],
    controllers: [OAuthController, OAuthGrantsController],
    providers: [
      OAuthService,
      { provide: PrismaService, useValue: fake.db },
      { provide: ConfigService, useValue: config },
      { provide: SecurityEventService, useValue: { log: jest.fn(async () => undefined) } },
      { provide: JwtService, useValue: jwt },
    ],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  installBodyParsers(app);
  await app.init();
  return { app, fake, jwt };
}

function exchangeForm(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    grant_type: "authorization_code",
    code: CODE,
    redirect_uri: REDIRECT,
    client_id: "claude",
    code_verifier: VERIFIER,
    ...overrides,
  };
}

describe("POST /oauth/token HTTP middleware (L2)", () => {
  it("accepts application/x-www-form-urlencoded authorization_code and refresh_token grants", async () => {
    const { app, fake } = await createApp();
    try {
      fake.seedCode();
      const exchange = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send(exchangeForm());
      expect(exchange.status).toBe(200);
      expect(exchange.headers["cache-control"]).toBe("no-store");
      expect(exchange.headers.pragma).toBe("no-cache");
      expect(exchange.body.token_type).toBe("Bearer");
      expect(exchange.body.scope).toBe("wallet:read risk:write");
      const refreshToken = exchange.body.refresh_token as string;
      expect(refreshToken).toBeTruthy();

      const rotated = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send({ grant_type: "refresh_token", refresh_token: refreshToken });
      expect(rotated.status).toBe(200);
      expect(rotated.headers["cache-control"]).toBe("no-store");
      expect(rotated.body.access_token).toBe("signed.access.jwt");
      expect(rotated.body.refresh_token).not.toBe(refreshToken);
    } finally {
      await app.close();
    }
  });

  it("keeps JSON token requests working and no-store on errors", async () => {
    const { app, fake } = await createApp();
    try {
      fake.seedCode();
      const res = await request(app.getHttpServer())
        .post("/oauth/token")
        .send(exchangeForm());
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");

      const bad = await request(app.getHttpServer())
        .post("/oauth/token")
        .send({ grant_type: "authorization_code", code: "unknown" });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toBe("invalid_request");
      expect(bad.headers["cache-control"]).toBe("no-store");
      expect(bad.headers.pragma).toBe("no-cache");
    } finally {
      await app.close();
    }
  });

  it("rejects duplicate form keys and non-string JSON values cleanly with no-store", async () => {
    const { app, fake } = await createApp();
    try {
      fake.seedCode();
      const duplicate = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send(
          "grant_type=refresh_token&grant_type=authorization_code&refresh_token=x&client_id=claude&client_id=claude",
        );
      expect(duplicate.status).toBe(400);
      expect(duplicate.body.error).toBe("invalid_request");
      expect(duplicate.headers["cache-control"]).toBe("no-store");

      const arrayValue = await request(app.getHttpServer())
        .post("/oauth/token")
        .send({ grant_type: ["refresh_token"] });
      expect(arrayValue.status).toBe(400);
      expect(arrayValue.body.error).toBe("invalid_request");
      expect(arrayValue.headers["cache-control"]).toBe("no-store");

      const arrayBody = await request(app.getHttpServer()).post("/oauth/token").send(["grant_type"]);
      expect(arrayBody.status).toBe(400);
      expect(arrayBody.body.error).toBe("invalid_request");
    } finally {
      await app.close();
    }
  });

  it("rejects a wrong content-type (unparsed body) with invalid_request and no-store", async () => {
    const { app } = await createApp();
    try {
      const res = await request(app.getHttpServer())
        .post("/oauth/token")
        .set("Content-Type", "text/plain")
        .send("grant_type=refresh_token&refresh_token=x");
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("invalid_request");
      expect(res.headers["cache-control"]).toBe("no-store");
    } finally {
      await app.close();
    }
  });

  it("enforces the 64kb body cap on form and JSON token requests", async () => {
    const { app } = await createApp();
    try {
      const bigForm = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send(`grant_type=refresh_token&refresh_token=${"x".repeat(70 * 1024)}`);
      expect(bigForm.status).toBe(413);
      expect(bigForm.headers["cache-control"]).toBe("no-store");

      const bigJson = await request(app.getHttpServer())
        .post("/oauth/token")
        .send({ grant_type: "refresh_token", refresh_token: "x".repeat(70 * 1024) });
      expect(bigJson.status).toBe(413);
      expect(bigJson.headers["cache-control"]).toBe("no-store");
    } finally {
      await app.close();
    }
  });

  it("M2: the testnet stack answers 404 for OAuth metadata, token and grant routes", async () => {
    const { app } = await createApp("testnet");
    try {
      for (const path of [
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-protected-resource",
        "/oauth/authorize?client_id=claude&redirect_uri=" + encodeURIComponent(REDIRECT),
        "/v1/agent/oauth/grants",
      ]) {
        const res = await request(app.getHttpServer()).get(path);
        expect(res.status).toBe(404);
        expect(res.body.message).toBe("Not found");
      }
      const token = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send({ grant_type: "refresh_token", refresh_token: "x" });
      expect(token.status).toBe(404);
      expect(token.body.message).toBe("Not found");
    } finally {
      await app.close();
    }
  });

  it("validates refresh client_id/resource binding and downscopes via form fields", async () => {
    const { app, fake } = await createApp();
    try {
      fake.seedCode();
      const exchange = await request(app.getHttpServer()).post("/oauth/token").type("form").send(exchangeForm());
      const refreshToken = exchange.body.refresh_token as string;

      const wrongClient = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: "other" });
      expect(wrongClient.status).toBe(400);
      expect(wrongClient.body.error).toBe("invalid_grant");
      expect(wrongClient.headers["cache-control"]).toBe("no-store");

      const wrongResource = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send({ grant_type: "refresh_token", refresh_token: refreshToken, resource: "https://evil.example/mcp" });
      expect(wrongResource.status).toBe(400);
      expect(wrongResource.body.error).toBe("invalid_grant");

      // The token was not consumed by rejected binding mismatches: a valid
      // downscoped rotation still succeeds and response/token scope narrows.
      const narrowed = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: "claude",
          resource: RESOURCE,
          scope: "wallet:read",
        });
      expect(narrowed.status).toBe(200);
      expect(narrowed.body.scope).toBe("wallet:read");
    } finally {
      await app.close();
    }
  });
});
