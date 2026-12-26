// `/mcp` authentication (apps/docs/insight.mdx).
//
// A bearer access token minted by OAuthService is the only credential accepted
// here: no cookie, no app token. Four checks, every call:
//   1. signature + issuer + expiry (local HMAC, no DB);
//   2. audience === this server's resource URL (RFC 8707) — an app/session
//      token can never be replayed against /mcp and vice versa;
//   3. the grant is still active and still bound to this client + resource,
//      so revoking a connection kills live tokens at the next request;
//   4. the client is still registered in the live MCP_OAUTH_CLIENTS set
//      (removing a client / `[]` disables existing access tokens too — M3);
//   5. the identity is still active in this stack's authoritative identity
//      table (deleted/suspended/missing loses all MCP authority — M1);
//   6. the per-PID request bucket.
// Anything unverifiable is a 401 with `WWW-Authenticate`, which is how an MCP
// client discovers where to authorize.
import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Request, Response } from "express";
import { verify } from "jsonwebtoken";
import { JWT_ISSUER } from "../../../../shared/app-config";
import { MCP_SCOPES, type McpScope } from "../../services/oauth/mcp-clients";
import type { McpAuth } from "../../services/mcp/mcp-auth.types";

export type { McpAuth };
import { OAuthService } from "../../services/oauth/oauth.service";
import { PrismaService } from "../../../../shared/db/prisma.service";

/** Per-PID bucket: a chatty agent cannot spend the server's budget for anyone else. */
const WINDOW_MS = 60_000;
const PER_PID_LIMIT = 120;
const MAX_TRACKED = 5_000;
/** `lastUsedAt` is a liveness hint for the owner, not an audit log: one write a minute is enough. */
const TOUCH_MS = 60_000;


type McpRequest = Request & { mcpAuth?: McpAuth };

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger(McpAuthGuard.name);
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly oauth: OAuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<McpRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const auth = await this.authenticate(req, res);
    this.throttle(auth.pid, res);
    req.mcpAuth = auth;
    return true;
  }

  private async authenticate(req: McpRequest, res: Response): Promise<McpAuth> {
    const header = req.headers.authorization ?? "";
    // RFC 6750: auth schemes are case-insensitive.
    const match = /^bearer\s+(.+)$/i.exec(header.trim());
    const token = match ? match[1].trim() : "";
    if (!token) return this.reject(res, "invalid_token", "A bearer access token is required");

    const resource = this.oauth.resourceUrl();
    let claims: Record<string, unknown>;
    try {
      claims = verify(token, this.config.getOrThrow<string>("JWT_ACCESS_SECRET"), {
        issuer: JWT_ISSUER,
        audience: resource,
        algorithms: ["HS256"],
      }) as Record<string, unknown>;
    } catch {
      // Expired, forged, wrong issuer, wrong audience — one answer, no oracle.
      return this.reject(res, "invalid_token", "The access token is not valid for this resource");
    }

    const pid = typeof claims.sub === "string" ? claims.sub : "";
    const grantId = typeof claims.grantId === "string" ? claims.grantId : "";
    const clientId = typeof claims.clientId === "string" ? claims.clientId : "";
    const tokenScopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(isScope) : [];
    const accountIds = Array.isArray(claims.accounts)
      ? claims.accounts.filter((id): id is string => typeof id === "string")
      : [];
    if (claims.type !== "access" || !pid || !grantId || !clientId) {
      return this.reject(res, "invalid_token", "The access token is not valid for this resource");
    }

    const grant = await this.prisma.mcpOAuthGrant.findFirst({
      where: { id: grantId, pid, clientId, status: "active", resource },
      select: { id: true, lastUsedAt: true, scopes: true },
    });
    if (!grant) return this.reject(res, "invalid_token", "The grant is no longer active");
    // M3: registration is live enablement. Removing the client (or `[]`) stops
    // its existing access tokens here without waiting for per-grant revocation.
    if (!this.oauth.isClientEnabled(clientId)) {
      return this.reject(res, "invalid_token", "The grant is no longer active");
    }
    // M1: the grant row is not identity authority. A deleted/suspended/missing
    // identity must never keep calling tools through an old active grant.
    const identity = await this.prisma.identity.findUnique({
      where: { pid },
      select: { status: true },
    });
    if (!identity || identity.status !== "active") {
      return this.reject(res, "invalid_token", "The grant is no longer active");
    }
    // Live narrowing: token-carried scopes never exceed the grant's current scopes.
    const granted = Array.isArray(grant.scopes) ? grant.scopes : [];
    const scopes = tokenScopes.filter((scope) => granted.includes(scope));

    const now = new Date();
    if (!grant.lastUsedAt || now.getTime() - grant.lastUsedAt.getTime() > TOUCH_MS) {
      await this.prisma.mcpOAuthGrant.updateMany({
        where: { id: grant.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - TOUCH_MS) } }] },
        data: { lastUsedAt: now },
      });
    }
    return { pid, grantId, clientId, scopes, accountIds };
  }

  private throttle(pid: string, res: Response): void {
    const now = Date.now();
    let bucket = this.buckets.get(pid);
    if (!bucket || bucket.resetAt <= now) {
      if (this.buckets.size >= MAX_TRACKED) {
        for (const [key, value] of this.buckets) if (value.resetAt <= now) this.buckets.delete(key);
      }
      bucket = { count: 0, resetAt: now + WINDOW_MS };
      this.buckets.set(pid, bucket);
    }
    bucket.count += 1;
    if (bucket.count > PER_PID_LIMIT) {
      res.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
      throw new HttpException({ error: "rate_limited", error_description: "Too many MCP requests" }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** 401 + discovery hint. The body is an OAuth error, never a protocol response. */
  private reject(res: Response, error: string, description: string): never {
    this.logger.debug(`mcp auth rejected: ${description}`);
    res.setHeader(
      "WWW-Authenticate",
      `Bearer resource_metadata="${this.resourceMetadataUrl()}"`,
    );
    throw new HttpException({ error, error_description: description }, HttpStatus.UNAUTHORIZED);
  }

  private resourceMetadataUrl(): string {
    return new URL("/.well-known/oauth-protected-resource", this.oauth.resourceUrl()).toString();
  }
}

function isScope(value: string): value is McpScope {
  return (MCP_SCOPES as readonly string[]).includes(value);
}
