import { ConfigService } from "@nestjs/config";
import { ExecutionContext } from "@nestjs/common";
import { sign } from "jsonwebtoken";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { McpAuthGuard } from "../../../../../src/modules/identity/api/mcp/mcp-auth.guard";

const SECRET = "test-secret";
const RESOURCE = "https://api.peridot.id/mcp";
const PID = "ifal@pid";

function token(overrides: Record<string, unknown> = {}, options: Record<string, unknown> = {}): string {
  return sign(
    { sub: PID, type: "access", grantId: "grant-1", clientId: "claude", scope: "wallet:read", accounts: [], ...overrides },
    SECRET,
    { issuer: "peridot-id", audience: RESOURCE, expiresIn: "10m", ...options },
  );
}

function setup(grant: unknown = { id: "grant-1", lastUsedAt: new Date(), scopes: ["wallet:read"] }) {
  const prisma = {
    mcpOAuthGrant: {
      findFirst: jest.fn(async () => grant as any),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const oauth = { resourceUrl: () => RESOURCE };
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

  it("accepts a live grant and attaches the token scope", async () => {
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

  it("caps requests per PID", async () => {
    const { guard } = setup();
    const { ctx } = context(`Bearer ${token()}`);
    for (let i = 0; i < 120; i += 1) await guard.canActivate(ctx);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ status: 429 });
  });
});
