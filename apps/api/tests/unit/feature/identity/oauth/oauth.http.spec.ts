// L2: real HTTP/bootstrap-level OAuth token tests through the actual body
// parser chain (JSON + route-scoped urlencoded), controller and service.
import { NestExpressApplication } from "@nestjs/platform-express";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { sign } from "jsonwebtoken";
import { createHash } from "node:crypto";
import request from "supertest";
import { installBodyParsers } from "../../../../../src/main";
import { OAuthController, OAuthGrantsController } from "../../../../../src/modules/identity/api/oauth/oauth.controller";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { pkceS256Challenge } from "../../../../../src/modules/identity/services/auth/sso.service";
import { JwtStrategy } from "../../../../../src/modules/identity/services/auth/jwt.strategy";
import { JWT_AUD_SESSION, JWT_ISSUER } from "../../../../../src/shared/app-config";
import { MCP_SCOPES } from "../../../../../src/shared/mcp-clients";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CLIENTS = JSON.stringify([{ clientId: "claude", name: "Claude", redirectUris: [REDIRECT] }]);
const RESOURCE = "https://api.peridot.id/mcp";
const VERIFIER = "a".repeat(43) + "b".repeat(10);
const CHALLENGE = pkceS256Challenge(VERIFIER);
const CODE = "one-time-code";
const REQUEST_ID = "44444444-4444-4444-8444-444444444444";
const ACCESS_SECRET = "access-secret";

function sessionToken(pid = "ifal@pid"): string {
  return sign(
    { sub: pid, type: "access", iss: JWT_ISSUER, aud: JWT_AUD_SESSION },
    ACCESS_SECRET,
    { expiresIn: "1h" },
  );
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Minimal in-memory Prisma double for the OAuth tables the token flow touches. */
function fakePrisma() {
  let seq = 0;
  const codes = new Map<string, any>();
  const grants = new Map<string, any>();
  const refresh = new Map<string, any>();
  const requests = new Map<string, any>();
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
    mcpOAuthRequest: {
      create: async ({ data }: any) => {
        const row = { id: REQUEST_ID, status: "pending", consumedAt: null, viewedPid: null, ...data };
        requests.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }: any) => {
        const row = requests.get(where.id);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: any) => {
        const row = requests.get(where.id);
        if (!row) return { count: 0 };
        if (where.status && row.status !== where.status) return { count: 0 };
        if (where.consumedAt === null && row.consumedAt !== null && row.consumedAt !== undefined) return { count: 0 };
        if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) return { count: 0 };
        if (where.viewedPid && row.viewedPid !== where.viewedPid) return { count: 0 };
        if (
          Array.isArray(where.OR) &&
          !where.OR.some((o: any) => (o.viewedPid === null ? !row.viewedPid : row.viewedPid === o.viewedPid))
        ) {
          return { count: 0 };
        }
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    chainAccount: {
      findMany: async () => [
        { id: "acc-1", address: "0xabc", status: "active", chain: { namespace: "eip155", reference: "56" } },
      ],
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
  const seedRequest = (overrides: Record<string, unknown> = {}) => {
    requests.set(REQUEST_ID, {
      id: REQUEST_ID,
      clientId: "claude",
      redirectUri: REDIRECT,
      resource: RESOURCE,
      scopes: ["wallet:read"],
      state: "st-1",
      codeChallenge: CHALLENGE,
      status: "pending",
      viewedPid: null,
      viewedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
      ...overrides,
    });
  };
  return { db, codes, grants, refresh, requests, seedCode, seedRequest };
}

async function createApp(
  network: "mainnet" | "testnet" = "mainnet",
  opts: { clients?: string } = {},
) {
  const fake = fakePrisma();
  const config = {
    get: (key: string, def?: unknown) => {
      if (key === "MCP_OAUTH_CLIENTS") return opts.clients ?? CLIENTS;
      if (key === "API_URL") return "https://api.peridot.id";
      if (key === "WALLET_URL") return "https://peridot.id";
      if (key === "PID_NETWORK") return network;
      return def;
    },
    getOrThrow: (key: string) => {
      if (key === "JWT_ACCESS_SECRET") return ACCESS_SECRET;
      throw new Error(`missing ${key}`);
    },
  };
  const jwt = { signAsync: jest.fn(async () => "signed.access.jwt") };
  const moduleRef = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot([{ ttl: 60000, limit: 1000 }]),
      PassportModule.register({ session: false }),
    ],
    controllers: [OAuthController, OAuthGrantsController],
    providers: [
      JwtStrategy,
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

describe("OAuth discovery, authorize and consent HTTP surface", () => {
  it("serves the authorization-server and protected-resource metadata payloads", async () => {
    const { app } = await createApp();
    try {
      const authServer = await request(app.getHttpServer()).get("/.well-known/oauth-authorization-server");
      expect(authServer.status).toBe(200);
      expect(authServer.body).toEqual({
        issuer: "https://api.peridot.id",
        authorization_endpoint: "https://api.peridot.id/oauth/authorize",
        token_endpoint: "https://api.peridot.id/oauth/token",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: true,
        scopes_supported: MCP_SCOPES,
        resource: RESOURCE,
        registration_endpoint: "https://api.peridot.id/oauth/register",
      });

      const protectedResource = await request(app.getHttpServer()).get(
        "/.well-known/oauth-protected-resource",
      );
      expect(protectedResource.status).toBe(200);
      expect(protectedResource.body).toEqual({
        resource: RESOURCE,
        authorization_servers: ["https://api.peridot.id"],
        scopes_supported: MCP_SCOPES,
        bearer_methods_supported: ["header"],
      });

      // RFC 9728 path-suffix form (clients that derive <origin>/.well-known/oauth-protected-resource/mcp).
      const protectedResourcePath = await request(app.getHttpServer()).get(
        "/.well-known/oauth-protected-resource/mcp",
      );
      expect(protectedResourcePath.status).toBe(200);
      expect(protectedResourcePath.body).toEqual(protectedResource.body);
    } finally {
      await app.close();
    }
  });

  it("GET /oauth/authorize redirects to wallet consent and sends protocol errors back with iss/state", async () => {
    const { app } = await createApp();
    try {
      const ok = await request(app.getHttpServer()).get("/oauth/authorize").query({
        response_type: "code",
        client_id: "claude",
        redirect_uri: REDIRECT,
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "wallet:read",
        state: "st-1",
      });
      expect(ok.status).toBe(302);
      const consent = new URL(ok.headers.location);
      expect(consent.origin + consent.pathname).toBe("https://peridot.id/consent");
      expect(consent.searchParams.get("request")).toBe(REQUEST_ID);
      expect(consent.searchParams.get("env")).toBe("mainnet");

      // Missing PKCE challenge is a protocol error returned to the client redirect.
      const protocolError = await request(app.getHttpServer()).get("/oauth/authorize").query({
        response_type: "code",
        client_id: "claude",
        redirect_uri: REDIRECT,
        state: "st-1",
      });
      expect(protocolError.status).toBe(302);
      const back = new URL(protocolError.headers.location);
      expect(back.origin + back.pathname).toBe(REDIRECT);
      expect(back.searchParams.get("error")).toBe("invalid_request");
      expect(back.searchParams.get("state")).toBe("st-1");
      expect(back.searchParams.get("iss")).toBe("https://api.peridot.id");
      expect(back.searchParams.get("code")).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("GET /oauth/authorize never redirects an unregistered client or redirect_uri", async () => {
    const { app } = await createApp();
    try {
      const badRedirect = await request(app.getHttpServer()).get("/oauth/authorize").query({
        response_type: "code",
        client_id: "claude",
        redirect_uri: "https://evil.example/cb",
        code_challenge: CHALLENGE,
        state: "st-1",
      });
      expect(badRedirect.status).toBe(400);
      expect(badRedirect.headers.location).toBeUndefined();
      expect(badRedirect.body.error).toBe("invalid_request");

      const unknownClient = await request(app.getHttpServer()).get("/oauth/authorize").query({
        response_type: "code",
        client_id: "unknown",
        redirect_uri: REDIRECT,
        code_challenge: CHALLENGE,
        state: "st-1",
      });
      expect(unknownClient.status).toBe(401);
      expect(unknownClient.headers.location).toBeUndefined();
      expect(unknownClient.body.error).toBe("invalid_client");
    } finally {
      await app.close();
    }
  });

  it("GET /oauth/consent/:id requires a session and only the PID that viewed it", async () => {
    const { app, fake } = await createApp();
    try {
      fake.seedRequest();

      const unauthenticated = await request(app.getHttpServer()).get(`/oauth/consent/${REQUEST_ID}`);
      expect(unauthenticated.status).toBe(401);

      const viewed = await request(app.getHttpServer())
        .get(`/oauth/consent/${REQUEST_ID}`)
        .set("Authorization", `Bearer ${sessionToken("ifal@pid")}`);
      expect(viewed.status).toBe(200);
      expect(viewed.body.pid).toBe("ifal@pid");
      expect(viewed.body.accounts).toEqual([
        { id: "acc-1", namespace: "eip155", chainRef: "56", chainId: 56, address: "0xabc", status: "active" },
      ]);
      // First view binds the request to that PID.
      expect(fake.requests.get(REQUEST_ID).viewedPid).toBe("ifal@pid");

      const otherPid = await request(app.getHttpServer())
        .get(`/oauth/consent/${REQUEST_ID}`)
        .set("Authorization", `Bearer ${sessionToken("other@pid")}`);
      expect(otherPid.status).toBe(403);

      const missing = await request(app.getHttpServer())
        .get("/oauth/consent/55555555-5555-4555-8555-555555555555")
        .set("Authorization", `Bearer ${sessionToken("ifal@pid")}`);
      expect(missing.status).toBe(404);

      const invalid = await request(app.getHttpServer())
        .get("/oauth/consent/not-a-uuid")
        .set("Authorization", `Bearer ${sessionToken("ifal@pid")}`);
      expect(invalid.status).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe("Dynamic client registration for local code agents (RFC 7591)", () => {
  const LOOPBACK = "http://localhost:53682/callback";
  const LOOPBACK_2 = "http://127.0.0.1:53683/callback";
  const registrationBody = (overrides: Record<string, unknown> = {}) => ({
    client_name: "Claude Code (local)",
    redirect_uris: [LOOPBACK],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    ...overrides,
  });

  it("registers a loopback client and lets it reach the consent screen", async () => {
    const { app } = await createApp();
    try {
      const registered = await request(app.getHttpServer())
        .post("/oauth/register")
        .send(registrationBody({ redirect_uris: [LOOPBACK, LOOPBACK_2, LOOPBACK] }));
      expect(registered.status).toBe(201);
      expect(registered.headers["cache-control"]).toBe("no-store");
      expect(registered.body.token_endpoint_auth_method).toBe("none");
      expect(registered.body.grant_types).toEqual(["authorization_code", "refresh_token"]);
      expect(registered.body.response_types).toEqual(["code"]);
      expect(registered.body.client_name).toBe("Claude Code (local)");
      expect(registered.body.redirect_uris).toEqual([LOOPBACK, LOOPBACK_2]);
      expect(typeof registered.body.client_id).toBe("string");
      expect(registered.body.client_id.startsWith("dcr_")).toBe(true);
      expect(registered.body.client_secret).toBeUndefined();

      const clientId = registered.body.client_id as string;
      const authorize = await request(app.getHttpServer()).get("/oauth/authorize").query({
        response_type: "code",
        client_id: clientId,
        redirect_uri: LOOPBACK,
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "wallet:read",
        state: "st-local",
      });
      expect(authorize.status).toBe(302);
      expect(authorize.headers.location.startsWith("https://peridot.id/consent?")).toBe(true);

      // A dynamic client cannot redirect to a URI it did not register.
      const wrongRedirect = await request(app.getHttpServer()).get("/oauth/authorize").query({
        response_type: "code",
        client_id: clientId,
        redirect_uri: "http://localhost:9999/callback",
        code_challenge: CHALLENGE,
        state: "st-local",
      });
      expect(wrongRedirect.status).toBe(400);
      expect(wrongRedirect.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("exchanges an authorization code for a dynamically registered client", async () => {
    const { app, fake } = await createApp();
    try {
      const registered = await request(app.getHttpServer())
        .post("/oauth/register")
        .send(registrationBody());
      const clientId = registered.body.client_id as string;
      expect(clientId).toBeTruthy();
      fake.seedCode({
        clientId,
        redirectUri: LOOPBACK,
        resource: RESOURCE,
        scopes: ["wallet:read"],
      });
      const exchanged = await request(app.getHttpServer())
        .post("/oauth/token")
        .type("form")
        .send(exchangeForm({ client_id: clientId, redirect_uri: LOOPBACK }));
      expect(exchanged.status).toBe(200);
      expect(exchanged.body.access_token).toBe("signed.access.jwt");
      expect(exchanged.body.refresh_token).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  it("rejects non-loopback redirect URIs and invalid client metadata", async () => {
    const { app } = await createApp();
    try {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ redirect_uris: ["https://evil.example/callback"] }, "invalid_redirect_uri"],
        [{ redirect_uris: ["http://localhost.evil.example/callback"] }, "invalid_redirect_uri"],
        [{ redirect_uris: ["http://user:pass@localhost:8080/callback"] }, "invalid_redirect_uri"],
        [{ redirect_uris: ["http://localhost:8080/callback#frag"] }, "invalid_redirect_uri"],
        [{ redirect_uris: [] }, "invalid_redirect_uri"],
        [{ redirect_uris: ["http://localhost:1/cb", "http://localhost:2/cb", "http://localhost:3/cb", "http://localhost:4/cb", "http://localhost:5/cb", "http://localhost:6/cb"] }, "invalid_redirect_uri"],
        [{ client_name: "" }, "invalid_client_metadata"],
        [{ client_name: "x".repeat(65) }, "invalid_client_metadata"],
        [{ client_name: 123 }, "invalid_client_metadata"],
        [{ token_endpoint_auth_method: "client_secret_basic" }, "invalid_client_metadata"],
        [{ grant_types: ["client_credentials"] }, "invalid_client_metadata"],
        [{ response_types: ["token"] }, "invalid_client_metadata"],
      ];
      for (const [override, error] of cases) {
        const res = await request(app.getHttpServer()).post("/oauth/register").send(registrationBody(override));
        expect(res.status).toBe(400);
        expect(res.body.client_id).toBeUndefined();
        expect(res.body.error).toBe(error);
      }
      const notObject = await request(app.getHttpServer()).post("/oauth/register").send([registrationBody()]);
      expect(notObject.status).toBe(400);
      expect(notObject.body.error).toBe("invalid_client_metadata");
    } finally {
      await app.close();
    }
  });

  it("disables dynamic registration and existing dynamic clients when MCP_OAUTH_CLIENTS=[]", async () => {
    const open = await createApp();
    let clientId = "";
    try {
      const registered = await request(open.app.getHttpServer())
        .post("/oauth/register")
        .send(registrationBody());
      clientId = registered.body.client_id as string;
    } finally {
      await open.app.close();
    }

    const closed = await createApp("mainnet", { clients: "[]" });
    try {
      const meta = await request(closed.app.getHttpServer()).get("/.well-known/oauth-authorization-server");
      expect(meta.status).toBe(200);
      expect(meta.body.registration_endpoint).toBeUndefined();
      const denied = await request(closed.app.getHttpServer())
        .post("/oauth/register")
        .send(registrationBody());
      expect(denied.status).toBe(403);
      expect(denied.body.error).toBe("invalid_client_metadata");
      const authorize = await request(closed.app.getHttpServer()).get("/oauth/authorize").query({
        response_type: "code",
        client_id: clientId,
        redirect_uri: LOOPBACK,
        code_challenge: CHALLENGE,
        state: "st-closed",
      });
      expect(authorize.status).toBe(401);
      expect(authorize.body.error).toBe("invalid_client");
    } finally {
      await closed.app.close();
    }
  });
});
