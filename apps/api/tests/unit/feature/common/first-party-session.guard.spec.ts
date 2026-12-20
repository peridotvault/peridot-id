import { ExecutionContext } from "@nestjs/common";
import { FirstPartySessionGuard } from "../../../../src/shared/first-party-session.guard";

function context(req: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe("FirstPartySessionGuard", () => {
  const guard = new FirstPartySessionGuard();

  it("allows a first-party user session", () => {
    expect(guard.canActivate(context({ user: { pid: "ifal@pid" } }))).toBe(true);
  });

  it("rejects machine app tokens, SSO read tokens and unauthenticated callers", () => {
    expect(() => guard.canActivate(context({ user: { pid: "ifal@pid", app: "app-1" } }))).toThrow();
    expect(() => guard.canActivate(context({ user: { pid: "ifal@pid", scope: "read" } }))).toThrow();
    expect(() => guard.canActivate(context({ user: {} }))).toThrow();
    expect(() => guard.canActivate(context({}))).toThrow();
  });

  it("rejects any request carrying MCP auth context", () => {
    expect(() => guard.canActivate(context({ user: { pid: "ifal@pid" }, mcpAuth: {} }))).toThrow();
  });
});
