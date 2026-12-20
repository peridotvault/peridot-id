import { ConfigService } from "@nestjs/config";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { MainnetOnlyGuard, mainnetSurfaceEnabled } from "../../../../src/shared/mainnet-only.guard";
import { OAuthController, OAuthGrantsController } from "../../../../src/modules/identity/api/oauth/oauth.controller";
import { McpController } from "../../../../src/modules/identity/api/mcp/mcp.controller";
import { AgentPaymentsController } from "../../../../src/modules/money/api/agent-payments/agent-payments.controller";

function guardFor(network: string | undefined): MainnetOnlyGuard {
  const config = { get: (key: string) => (key === "PID_NETWORK" ? network : undefined) };
  return new MainnetOnlyGuard(config as unknown as ConfigService);
}

describe("MainnetOnlyGuard (M2)", () => {
  it("allows the MCP/OAuth/payment surface on mainnet (default when unset)", () => {
    expect(mainnetSurfaceEnabled(undefined)).toBe(true);
    expect(mainnetSurfaceEnabled("mainnet")).toBe(true);
    expect(guardFor(undefined).canActivate({} as never)).toBe(true);
    expect(guardFor("mainnet").canActivate({} as never)).toBe(true);
  });

  it("fails closed with a non-disclosing 404 on the testnet stack", () => {
    expect(mainnetSurfaceEnabled("testnet")).toBe(false);
    expect(() => guardFor("testnet").canActivate({} as never)).toThrow(/Not found/);
    try {
      guardFor("testnet").canActivate({} as never);
    } catch (err) {
      expect(err).toMatchObject({ status: 404, response: { statusCode: 404, message: "Not found" } });
    }
  });

  it("guards /mcp, /oauth/* (incl. .well-known/oauth-*), /v1/agent/oauth/* and /v1/agent/payments/* controllers", () => {
    for (const controller of [OAuthController, OAuthGrantsController, McpController, AgentPaymentsController]) {
      const guards = (Reflect.getMetadata(GUARDS_METADATA, controller) ?? []) as unknown[];
      expect(guards).toContain(MainnetOnlyGuard);
      // Must run before auth/route guards so testnet gets a 404, not a 401.
      expect(guards[0]).toBe(MainnetOnlyGuard);
    }
  });
});
