// The MCP authorization server's HTTP surface (apps/docs/insight.mdx).
//
// `/oauth/*` and `/.well-known/*` are protocol endpoints, not app routes: they
// carry no `v1` prefix, and only `/oauth/token` is meant for a machine. The
// consent endpoints are ordinary cookie-session writes, so they keep the guards
// every other user-facing write uses.
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Throttle } from "@nestjs/throttler";
import { Response } from "express";
import { resolveServiceUrls } from "../../../../shared/app-config";
import { CsrfOriginGuard } from "../../../../shared/csrf-origin.guard";
import { MainnetOnlyGuard } from "../../../../shared/mainnet-only.guard";
import { AuthenticatedUser, CurrentUser } from "../../../../shared/current-user.decorator";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import { UserTokenGuard } from "../../../../shared/user-token.guard";
import { MCP_SCOPES } from "../../services/oauth/mcp-clients";
import { OAuthError, OAuthService, type ConsentView, type McpGrantView, type McpTokenResponse } from "../../services/oauth/oauth.service";
import { OAuthConsentDto } from "../../schemas/oauth/dto/oauth.dto";

/** Repeatable query params arrive as arrays — only a single string is a valid value. */
function one(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

@Controller()
@UseGuards(MainnetOnlyGuard)
export class OAuthController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly config: ConfigService,
  ) {}

  @Get(".well-known/oauth-authorization-server")
  authorizationServer(): Record<string, unknown> {
    const base = this.issuer();
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: MCP_SCOPES,
      resource: this.oauth.resourceUrl(),
      ...(this.oauth.registrationEnabled() ? { registration_endpoint: `${base}/oauth/register` } : {}),
    };
  }

  @Get(".well-known/oauth-protected-resource")
  protectedResource(): Record<string, unknown> {
    return {
      resource: this.oauth.resourceUrl(),
      authorization_servers: [this.issuer()],
      scopes_supported: MCP_SCOPES,
      bearer_methods_supported: ["header"],
    };
  }

  /** RFC 9728 path-suffix form for clients that derive `/.well-known/oauth-protected-resource/<path>`. */
  @Get(".well-known/oauth-protected-resource/mcp")
  protectedResourceForMcp(): Record<string, unknown> {
    return this.protectedResource();
  }

  /**
   * RFC 7591 dynamic registration for local code agents (loopback redirect
   * URIs only). Public clients, PKCE mandatory, no client secret; consent still
   * needs the wallet owner's browser approval. Disabled with MCP_OAUTH_CLIENTS=[].
   */
  @Post("oauth/register")
  @HttpCode(201)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  register(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Record<string, unknown> {
    res.setHeader("Cache-Control", "no-store");
    return this.oauth.register(body);
  }

  /**
   * Browser entry from an MCP client. Only a registered client + exact redirect
   * may receive a redirect at all; everything after that is a protocol error
   * returned to the client's own URI with the original `state`.
   */
  @Get("oauth/authorize")
  async authorize(
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    const clientId = one(query["client_id"]);
    const redirectUri = one(query["redirect_uri"]);
    const state = one(query["state"]);
    this.oauth.clientForRedirect(clientId, redirectUri);
    try {
      const { requestId } = await this.oauth.prepare({
        responseType: one(query["response_type"]),
        clientId,
        redirectUri,
        codeChallenge: one(query["code_challenge"]),
        codeChallengeMethod: one(query["code_challenge_method"]),
        resource: one(query["resource"]),
        scope: one(query["scope"]),
        state,
      });
      const walletUrl = resolveServiceUrls((key, def) => this.config.get(key, def)).walletUrl.replace(/\/+$/, "");
      // L4: the issuing stack environment rides the wallet link so the wallet
      // talks to this stack's DB even if another mode is saved in the browser.
      res.redirect(
        302,
        `${walletUrl}/consent?request=${encodeURIComponent(requestId)}&env=${this.oauth.environment()}`,
      );
    } catch (err) {
      // A non-protocol failure must stay a 500: redirecting it would tell the
      // client an authorization decision was made when none was.
      if (!(err instanceof OAuthError)) throw err;
      const url = new URL(redirectUri as string);
      url.searchParams.set("error", err.code);
      if (state) url.searchParams.set("state", state);
      url.searchParams.set("iss", this.oauth.issuerUrl());
      res.redirect(302, url.toString());
    }
  }

  /** What the consent screen renders. Session-only, and only for a pending request. */
  @Get("oauth/consent/:requestId")
  @UseGuards(JwtAuthGuard)
  consentView(
    @CurrentUser() user: AuthenticatedUser,
    @Param("requestId", ParseUUIDPipe) requestId: string,
  ): Promise<ConsentView> {
    return this.oauth.view(user.pid, requestId);
  }

  @Post("oauth/authorize/consent")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, UserTokenGuard, CsrfOriginGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  consent(@CurrentUser() user: AuthenticatedUser, @Body() dto: OAuthConsentDto): Promise<{ redirectTo: string }> {
    return this.oauth.consent(user.pid, dto.requestId, dto.decision, dto.accountIds ?? []);
  }

  /** Machine endpoint. No cookies are read here, and nothing is cached. */
  @Post("oauth/token")
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  token(
    @Body() body: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<McpTokenResponse> {
    // no-store applies to errors as well as token responses.
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    // L2: JSON and form-encoded bodies both land here (main.ts mounts a bounded
    // urlencoded parser on this route). Reject arrays (duplicate form keys /
    // JSON arrays) and non-string values instead of silently selecting a value.
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new OAuthError("invalid_request", "Token request parameters are invalid");
    }
    const flat: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(body)) {
      if (typeof value !== "string") {
        throw new OAuthError("invalid_request", `Duplicated or invalid token parameter: ${key}`);
      }
      flat[key] = value;
    }
    return this.oauth.token(flat);
  }

  private issuer(): string {
    return this.oauth.issuerUrl();
  }
}

/** The owner's view of live MCP connections (revoke revokes the grant + its refresh family). */
@Controller("v1/agent/oauth")
@UseGuards(MainnetOnlyGuard)
export class OAuthGrantsController {
  constructor(private readonly oauth: OAuthService) {}

  @Get("grants")
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  list(@CurrentUser() user: AuthenticatedUser): Promise<McpGrantView[]> {
    return this.oauth.listGrants(user.pid);
  }

  @Delete("grants/:id")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<{ ok: true }> {
    await this.oauth.revokeGrant(user.pid, id);
    return { ok: true };
  }
}
