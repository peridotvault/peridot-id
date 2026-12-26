import { ConfigService } from "@nestjs/config";
import { ExecutionContext } from "@nestjs/common";
import { sign } from "jsonwebtoken";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { McpAuthGuard } from "../../../../../src/modules/identity/api/mcp/mcp-auth.guard";

const SECRET = "test-secret";
const RESOURCE = "https://api.peridot.id/mcp";
const PID = "ifal@pid";
const CLIENTS = JSON.stringify([
  { clientId: "claude", name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] },
]);

function token(overrides: Record<string, unknown> = {}, options: Record<string, unknown> = {}): string {
  return sign(
    { sub: PID, type: "access", grantId: "grant-1", clientId: "claude", scope: "wallet:read", accounts: [], ...overrides },
    SECRET,
    { issuer: "peridot-id", audience: RESOURCE, expiresIn: "10m", ...options },
  );
}

function setup(
  grant: unknown = { id: "grant-1", lastUsedAt: new Date(), scopes: ["wallet:read"] },
  opts: { identity?: { status: string } | null; clients?: string } = {},
) {
  const identity = opts.identity === undefined ? { status: "active" } : opts.identity;
  const prisma = {
    mcpOAuthGrant: {
      findFirst: jest.fn(async () => grant as any),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    identity: {
      findUnique: jest.fn(async () => identity as any),
    },
  };
  const clients = opts.clients ?? CLIENTS;
  const oauth = {
    resourceUrl: () => RESOURCE,
    isClientEnabled: (clientId: string) => {
      try {
        const parsed = JSON.parse(clients) as Array<{ clientId?: string }>;
        if (!clients.trim()) return ["claude", "chatgpt"].includes(clientId);
        return Array.isArray(parsed) && parsed.some((c) => c.clientId === clientId);
      } catch {
        return false;
      }
    },
  };
  const config = { getOrThrow: () => SECRET };
  const guard = new McpAuthGuard(
    config as unknown as ConfigService,
    prisma as unknown as PrismaService,
    oauth as unknown as OAuthService,
  );
  return { guard, prisma };
}

function context(authorization?: string) {
  const headers: Record<string, string> = {};
  if (authorization) headers.authorization = authorization;
  const setHeader = jest.fn();
  const req: Record<string, any> = { headers };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader }) }),
  } as unknown as ExecutionContext;
  return { ctx, req, setHeader };
}

describe("McpAuthGuard", () => {
  it("rejects a missing token with a WWW-Authenticate discovery hint", async () => {
    const { guard } = setup();
    const { ctx, setHeader } = context();
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
    expect(setHeader).toHaveBeenCalledWith(
      "WWW-Authenticate",
      `Bearer resource_metadata="https://api.peridot.id/.well-known/oauth-protected-resource"`,
    );
  });

  it("accepts a live grant for an active identity and attaches the token scope", async () => {
    const { guard } = setup();
    const { ctx, req } = context(`Bearer ${token()}`);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.mcpAuth).toEqual({
      pid: PID,
      grantId: "grant-1",
      clientId: "claude",
      scopes: ["wallet:read"],
      accountIds: [],
    });
  });

  it("accepts a case-insensitive Bearer scheme (RFC 6750)", async () => {
    const { guard } = setup();
    for (const scheme of ["bearer", "BEARER", "BeArEr"]) {
      const { ctx, req } = context(`${scheme} ${token()}`);
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(req.mcpAuth.pid).toBe(PID);
    }
  });

  it("intersects token-carried scopes with the live grant scopes", async () => {
    const { guard } = setup({ id: "grant-1", lastUsedAt: new Date(), scopes: ["wallet:read"] });
    const { ctx, req } = context(`Bearer ${token({ scope: "wallet:read payments:request" })}`);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.mcpAuth.scopes).toEqual(["wallet:read"]);
  });

  it("rejects a token minted for another audience", async () => {
    const { guard } = setup();
    const { ctx } = context(`Bearer ${token({}, { audience: "https://api.peridot.id" })}`);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects an expired token", async () => {
    const { guard } = setup();
    const { ctx } = context(`Bearer ${token({}, { expiresIn: -10 })}`);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects a token whose grant is revoked", async () => {
    const { guard } = setup(null);
    const { ctx } = context(`Bearer ${token()}`);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });

  // M1: a deleted/missing/suspended identity loses all MCP authority even when
  // an active grant row still exists (e.g. a missed revocation or suspension).
  for (const [label, identity] of [
    ["deleted", { status: "deleted" }],
    ["suspended", { status: "suspended" }],
    ["missing", null],
  ] as const) {
    it(`rejects an active grant when the identity is ${label}`, async () => {
      const { guard, prisma } = setup(undefined, { identity });
      const { ctx } = context(`Bearer ${token()}`);
      await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
      expect(prisma.identity.findUnique).toHaveBeenCalledWith({
        where: { pid: PID },
        select: { status: true },
      });
    });
  }

  // M3: removing a client from MCP_OAUTH_CLIENTS (or setting `[]`) stops its
  // already-issued access tokens at the next request.
  it("rejects an active grant whose client is no longer registered", async () => {
    const { guard } = setup(undefined, { clients: "[]" });
    const { ctx } = context(`Bearer ${token()}`);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 401 });
  });

  it("still accepts a grant whose client remains registered", async () => {
    const { guard } = setup(undefined, {
      clients: JSON.stringify([
        { clientId: "chatgpt", name: "ChatGPT", redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"] },
        { clientId: "claude", name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] },
      ]),
    });
    const { ctx } = context(`Bearer ${token()}`);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it("caps requests per PID", async () => {
    const { guard } = setup();
    const { ctx } = context(`Bearer ${token()}`);
    for (let i = 0; i < 120; i += 1) await guard.canActivate(ctx);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 429 });
  });
});
