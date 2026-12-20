import { createParamDecorator, ExecutionContext } from "@nestjs/common";

export interface AuthenticatedUser {
  pid: string;
  /** Set when the request used a machine (client-credentials) token — the app's clientId. */
  app?: string;
  /** "read" = token is limited to safe (GET) routes. */
  scope?: string;
  /** SSO audience (`pid-sso`) read token — default identity/profile allowlist only. */
  sso?: boolean;
  /** Provider that authenticated this browser session, when known. */
  method?: string;
  /** Identity role — set only on the testnet path, from mainnet introspection. */
  role?: string;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => ctx.switchToHttp().getRequest().user,
);
