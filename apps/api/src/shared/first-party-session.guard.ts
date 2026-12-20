import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";

/**
 * First-party user-session guard for cookie/session-only surfaces (Agent
 * Payments review/approval/submission). Machine app tokens (`app`), SSO
 * read-scope tokens (`scope`) and MCP bearers (rejected earlier by the JWT
 * audience) can never call these routes — ownership is derived from the
 * session PID alone.
 */
@Injectable()
export class FirstPartySessionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      user?: { pid?: string; app?: string; scope?: string };
      mcpAuth?: unknown;
    }>();
    if (!req.user?.pid || req.user.app || req.user.scope || req.mcpAuth) {
      throw new ForbiddenException("First-party user session required");
    }
    return true;
  }
}
