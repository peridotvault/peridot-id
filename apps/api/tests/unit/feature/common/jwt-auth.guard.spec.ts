import { createHmac } from "node:crypto";
import { ExecutionContext, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { JwtAuthGuard } from "../../../../src/shared/jwt-auth.guard";
import { resetMainnetSessionCache } from "../../../../src/shared/network-auth";

const ACCESS_SECRET = "test-access-secret";

/** Same HS256 shape @nestjs/jwt emits for an app access token. */
function signAppToken(payload: Record<string, unknown>, secret = ACCESS_SECRET): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

function ctx(method: string, path = "/"): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ method, path }) }) } as unknown as ExecutionContext;
}

describe("JwtAuthGuard read-scope", () => {
  const guard = new JwtAuthGuard();

  it("allows GET for read-scoped tokens", () => {
    const u = guard.handleRequest(null, { pid: "a@pid", app: "pidapp_x", scope: "read" }, null, ctx("GET"));
    expect(u).toMatchObject({ pid: "a@pid" });
  });

  it("blocks writes for read-scoped tokens", () => {
    expect(() =>
      guard.handleRequest(null, { pid: "a@pid", scope: "read" }, null, ctx("POST", "/v1/fiat/transfers/x/confirm")),
    ).toThrow(ForbiddenException);
  });

  it("allows deposit sync for read-scoped tokens (safe self-corroboration)", () => {
    const u = guard.handleRequest(
      null,
      { pid: "a@pid", scope: "read" },
      null,
      ctx("POST", "/v1/fiat/deposits/abc-123/sync"),
    );
    expect(u).toMatchObject({ pid: "a@pid" });
  });

  it("rejects unscoped legacy machine tokens on transfers (ANT-344 H3: migration complete)", () => {
    expect(() =>
      guard.handleRequest(null, { pid: "a@pid", app: "pidapp_x" }, null, ctx("POST", "/v1/fiat/transfers/x/confirm")),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.handleRequest(null, { pid: "a@pid", app: "pidapp_x" }, null, ctx("POST", "/v1/fiat/transfers/inquiry")),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.handleRequest(null, { pid: "a@pid", app: "pidapp_x" }, null, ctx("POST", "/v1/fiat/transfers/x/cancel")),
    ).toThrow(ForbiddenException);
  });

  it("still allows unscoped machine tokens on reads (no transfer power needed)", () => {
    const u = guard.handleRequest(null, { pid: "a@pid", app: "pidapp_x" }, null, ctx("GET", "/v1/fiat/balance"));
    expect(u).toMatchObject({ pid: "a@pid" });
  });

  it("allows fiat:transfer-scoped machine tokens on POST /v1/fiat/transfers/* (ANT-286b)", () => {
    const u = guard.handleRequest(
      null,
      { pid: "a@pid", app: "pidapp_x", scope: "fiat:transfer" },
      null,
      ctx("POST", "/v1/fiat/transfers/inquiry"),
    );
    expect(u).toMatchObject({ pid: "a@pid", scope: "fiat:transfer" });
  });

  it("blocks mis-scoped machine tokens on POST /v1/fiat/transfers/* (fail closed)", () => {
    expect(() =>
      guard.handleRequest(
        null,
        { pid: "a@pid", app: "pidapp_x", scope: "other" },
        null,
        ctx("POST", "/v1/fiat/transfers/inquiry"),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.handleRequest(
        null,
        { pid: "a@pid", app: "pidapp_x", scope: "read" },
        null,
        ctx("POST", "/v1/fiat/transfers/abc/confirm"),
      ),
    ).toThrow(ForbiddenException);
  });
});

describe("M3: SSO read-token resource allowlist", () => {
  const guard = new JwtAuthGuard();
  const sso = { pid: "a@pid", scope: "read", sso: true, app: "pidapp_x" };

  it("allows identity + profile + own-wallet fiat reads", () => {
    for (const path of [
      "/v1/identity/me",
      "/v1/profile/me",
      "/v1/fiat/balance",
      "/v1/fiat/ledger",
      "/v1/fiat/deposits",
      "/v1/fiat/fee-policy",
    ]) {
      expect(guard.handleRequest(null, sso, null, ctx("GET", path))).toMatchObject({ pid: "a@pid" });
    }
  });

  it("denies credential, account, agent-payment, grant and other non-allowlisted reads", () => {
    for (const path of [
      "/v1/identity/credentials",
      "/v1/credentials",
      "/v1/account/summary",
      "/v1/agent-payments",
      "/v1/auth/grants",
      "/v1/fiat/transfers",
      "/v1/fiat/admin/chain",
    ]) {
      expect(() => guard.handleRequest(null, sso, null, ctx("GET", path))).toThrow(ForbiddenException);
    }
  });

  it("denies writes and even the read-scope deposit-sync exception", () => {
    expect(() => guard.handleRequest(null, sso, null, ctx("POST", "/v1/fiat/deposits/abc-123/sync"))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.handleRequest(null, sso, null, ctx("PATCH", "/v1/profile"))).toThrow(ForbiddenException);
  });
});

describe("JwtAuthGuard on the testnet stack", () => {
  const config = {
    get: (key: string, def?: string) =>
      key === "PID_NETWORK" ? "testnet" : key === "API_URL" ? "https://sandbox-api.peridot.id" : def,
  };
  const guard = new JwtAuthGuard(config as never);

  function reqCtx(cookie = "tok"): { ctx: ExecutionContext; req: { method: string; path: string; headers: Record<string, string>; cookies: Record<string, string>; user?: unknown } } {
    const req = { method: "GET", path: "/v1/chains", headers: {} as Record<string, string>, cookies: { pid_access: cookie } };
    return { ctx: { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext, req };
  }

  beforeEach(() => {
    resetMainnetSessionCache();
    globalThis.fetch = jest.fn(async () =>
      new Response(JSON.stringify({ pid: "ifal@pid" }), { status: 200, headers: { "content-type": "application/json" } }),
    ) as unknown as typeof fetch;
  });

  it("authenticates by introspecting the mainnet API", async () => {
    const { ctx, req } = reqCtx();
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.user).toMatchObject({ pid: "ifal@pid" });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.peridot.id/v1/auth/introspect",
      expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer tok" }) }),
    );
  });

  it("fails closed when mainnet rejects the session", async () => {
    globalThis.fetch = jest.fn(async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    const { ctx } = reqCtx();
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("accepts a machine token this stack minted, without asking mainnet", async () => {
    const local = new JwtAuthGuard({
      get: (key: string, def?: string) =>
        key === "PID_NETWORK" ? "testnet" : key === "JWT_ACCESS_SECRET" ? ACCESS_SECRET : def,
    } as never);
    const token = signAppToken({
      sub: "live2dev@pid",
      app: "pidapp_local",
      scope: "fiat:transfer",
      iss: "peridot-id",
      aud: "pid-app",
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    const req = { method: "POST", path: "/v1/fiat/transfers/inquiry", headers: { authorization: `Bearer ${token}` }, cookies: {} };
    const execution = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
    await expect(local.canActivate(execution)).resolves.toBe(true);
    expect(req).toMatchObject({ user: { pid: "live2dev@pid", app: "pidapp_local", scope: "fiat:transfer" } });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
