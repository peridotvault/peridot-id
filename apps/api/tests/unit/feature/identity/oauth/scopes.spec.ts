import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { MCP_SCOPES, parseScope } from "../../../../../src/modules/identity/services/oauth/mcp-clients";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CHALLENGE = "A".repeat(43);
const CLIENTS = JSON.stringify([{ clientId: "claude", name: "Claude", redirectUris: [REDIRECT] }]);

const BASE_PAYMENT_FREE = ["wallet:read", "rebalance:write", "risk:write"];

describe("MCP scope parsing (explicit payment consent)", () => {
  it("exposes payments:request as a grantable scope", () => {
    expect(MCP_SCOPES).toContain("payments:request");
    expect(MCP_SCOPES).toContain("payments:read");
  });

  it("omitted or empty scope excludes every payment scope", () => {
    for (const raw of [undefined, "", "   "]) {
      const scopes = parseScope(raw);
      expect(scopes).toEqual(BASE_PAYMENT_FREE);
      expect(scopes.some((s) => s.startsWith("payments:"))).toBe(false);
    }
  });

  it("payment scopes require explicit request and enforce narrower rights", () => {
    expect(parseScope("payments:request")).toEqual(["payments:request"]);
    expect(parseScope("payments:read")).toEqual(["payments:read"]);
    expect(parseScope("payments:read payments:request")).toEqual(["payments:read", "payments:request"]);
    expect(parseScope("wallet:read payments:request payments:request")).toEqual([
      "wallet:read",
      "payments:request",
    ]);
  });

  it("rejects unknown scopes instead of guessing", () => {
    expect(() => parseScope("payments:write")).toThrow(/unknown_scope/);
  });
});

describe("OAuth authorize parks only explicitly consented payment scopes", () => {
  function setup() {
    const prisma = {
      mcpOAuthRequest: {
        create: jest.fn(async ({ data }: any) => ({ id: "req-1", ...data })),
      },
    };
    const config = {
      get: jest.fn((key: string, def?: unknown) => {
        if (key === "MCP_OAUTH_CLIENTS") return CLIENTS;
        if (key === "API_URL") return "https://api.peridot.id";
        if (key === "WALLET_URL") return "https://peridot.id";
        return def;
      }),
      getOrThrow: jest.fn(() => "secret"),
    };
    const service = new OAuthService(
      prisma as unknown as PrismaService,
      config as unknown as ConfigService,
      { log: jest.fn() } as unknown as SecurityEventService,
      {} as JwtService,
    );
    return { service, prisma };
  }

  function baseInput(scope?: string) {
    return {
      responseType: "code",
      clientId: "claude",
      redirectUri: REDIRECT,
      codeChallenge: CHALLENGE,
      codeChallengeMethod: "S256",
      ...(scope === undefined ? {} : { scope }),
    };
  }

  it("omits payment scopes when scope is omitted or empty", async () => {
    const { service, prisma } = setup();
    await service.prepare(baseInput());
    await service.prepare(baseInput(""));
    for (const call of prisma.mcpOAuthRequest.create.mock.calls) {
      expect(call[0].data.scopes).toEqual(BASE_PAYMENT_FREE);
      expect(call[0].data.scopes.some((s: string) => s.startsWith("payments:"))).toBe(false);
    }
  });

  it("stores payment scopes only when explicitly requested", async () => {
    const { service, prisma } = setup();
    await service.prepare(baseInput("payments:request payments:read"));
    expect(prisma.mcpOAuthRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ scopes: ["payments:request", "payments:read"] }),
    });
  });
});
