// MCP OAuth authorization server (apps/docs/insight.mdx).
//
// Built on what the repo already has — `pkceVerifyS256`, hashed one-time codes,
// `JwtService` — because an OAuth library would only add response shapes we must
// match anyway (plan §1.2). Three rules hold the security of this file:
//   1. every credential is stored hashed (codes, refresh tokens);
//   2. every binding checked at issue time is re-checked at exchange time
//      (client, exact redirect URI, resource, PKCE, scope);
//   3. an access token's audience is the /mcp resource URL, so no session/app
//      route can ever accept one.
import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { createHash, randomBytes } from "node:crypto";
import { pkceVerifyS256 } from "../auth/sso.service";
import { JWT_ISSUER, MCP_ACCESS_TTL, MCP_CODE_TTL, MCP_CONSENT_TTL, MCP_REFRESH_TTL, parseTtlMs, resolveServiceUrls, ttlSeconds } from "../../../../shared/app-config";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { pidNetwork, type PidNetwork } from "../../../../shared/network";
import { SecurityEventService } from "../../../../shared/security/security-event.service";
import { parseMcpClients, parseScope, type McpOAuthClient, type McpScope } from "./mcp-clients";

const CODE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const STATE_MAX = 1024;

/** OAuth 2.0 error response (RFC 6749 §5.2) — the shape clients parse. */
export class OAuthError extends HttpException {
  constructor(readonly code: string, description: string, status = 400) {
    super({ error: code, error_description: description }, status);
  }
}

export interface ConsentView {
  /** The authenticated identity that loaded this consent (shown on the screen). */
  pid: string;
  /** Stack environment this consent belongs to (`env=` on the wallet link). */
  environment: PidNetwork;
  clientId: string;
  clientName: string;
  resource: string;
  scopes: McpScope[];
  redirectUri: string;
  expiresAt: string;
  /** EVM accounts this PID may hand the client (payment source in S4). */
  accounts: Array<{ id: string; chainId: number; address: string; status: string }>;
}

export interface McpTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface McpGrantView {
  id: string;
  clientId: string;
  clientName: string;
  resource: string;
  scopes: string[];
  accountIds: string[];
  lastUsedAt: Date | null;
  createdAt: Date;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);
  private readonly resource: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly security: SecurityEventService,
    private readonly jwt: JwtService,
  ) {
    if (this.currentClients().length === 0) {
      this.logger.warn("MCP_OAUTH_CLIENTS is empty — every MCP OAuth request will fail closed");
    }
    const explicit = (this.config.get<string>("MCP_RESOURCE_URL") ?? "").trim();
    const apiUrl = resolveServiceUrls((key, def) => this.config.get(key, def)).apiUrl.replace(/\/+$/, "");
    // One resource, one audience: the tokens are addressed to this exact URL.
    this.resource = (explicit || `${apiUrl}/mcp`).replace(/\/+$/, "");
  }

  /**
   * Registered MCP clients, read from config on each use. Registration is live
   * enablement (M3): removing a client or setting `[]` disables its existing
   * access tokens and refresh rotation as well as fresh authorization.
   */
  private currentClients(): McpOAuthClient[] {
    return parseMcpClients(this.config.get<string>("MCP_OAUTH_CLIENTS"));
  }

  /** True when `clientId` is currently registered in MCP_OAUTH_CLIENTS. */
  isClientEnabled(clientId: string): boolean {
    return this.currentClients().some((c) => c.clientId === clientId);
  }

  /** Deployment environment: mainnet has identity authority; testnet does not expose this surface. */
  environment(): PidNetwork {
    return pidNetwork(this.config.get<string>("PID_NETWORK"));
  }

  /** The protected resource URL tokens are minted for. */
  resourceUrl(): string {
    return this.resource;
  }

  /** OAuth issuer URL (also the RFC 9207 `iss` authorization-response parameter). */
  issuerUrl(): string {
    return resolveServiceUrls((key, def) => this.config.get(key, def)).apiUrl.replace(/\/+$/, "");
  }

  client(clientId: string): McpOAuthClient {
    const client = this.currentClients().find((c) => c.clientId === clientId);
    if (!client) throw new OAuthError("invalid_client", "Unknown client", 401);
    return client;
  }

  /**
   * The only two values that decide where an error may be sent. Checked before
   * anything else, so an unregistered redirect_uri never receives a redirect.
   */
  clientForRedirect(clientId: string | undefined, redirectUri: string | undefined): McpOAuthClient {
    if (!clientId) throw new OAuthError("invalid_request", "client_id is required");
    const client = this.client(clientId);
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      throw new OAuthError("invalid_request", "redirect_uri is not registered for this client");
    }
    return client;
  }

  /**
   * Validate an `/oauth/authorize` request and park it for consent. Nothing is
   * granted here: the row is a pending question, single use, 10 minutes.
   */
  async prepare(input: {
    responseType?: string;
    clientId?: string;
    redirectUri?: string;
    codeChallenge?: string;
    codeChallengeMethod?: string;
    resource?: string;
    scope?: string;
    state?: string;
  }): Promise<{ requestId: string }> {
    if (input.responseType !== "code") throw new OAuthError("unsupported_response_type", "Only response_type=code");
    const client = this.clientForRedirect(input.clientId, input.redirectUri);
    // Checked above: a missing redirect_uri never reaches this point.
    const redirectUri = input.redirectUri as string;
    // PKCE is mandatory for every client: these are public clients (no secret).
    if (input.codeChallengeMethod && input.codeChallengeMethod !== "S256") {
      throw new OAuthError("invalid_request", "code_challenge_method must be S256");
    }
    if (!input.codeChallenge || !CODE_CHALLENGE_RE.test(input.codeChallenge)) {
      throw new OAuthError("invalid_request", "a valid code_challenge is required");
    }
    const resource = (input.resource ?? this.resource).replace(/\/+$/, "");
    if (resource !== this.resource) throw new OAuthError("invalid_target", "resource does not match this server");
    if (input.state !== undefined && input.state.length > STATE_MAX) {
      throw new OAuthError("invalid_request", "state is too long");
    }
    let scopes: McpScope[];
    try {
      scopes = parseScope(input.scope);
    } catch (err) {
      throw new OAuthError("invalid_scope", err instanceof Error ? err.message : "unknown scope");
    }

    const request = await this.prisma.mcpOAuthRequest.create({
      data: {
        clientId: client.clientId,
        redirectUri,
        resource,
        scopes,
        state: input.state ?? null,
        codeChallenge: input.codeChallenge,
        expiresAt: new Date(Date.now() + parseTtlMs(MCP_CONSENT_TTL, "MCP_CONSENT_TTL")),
      },
    });
    return { requestId: request.id };
  }

  /**
   * What the consent screen shows. Only a pending, unexpired, unconsumed
   * request. The first authenticated view binds the request to that PID (L1):
   * another PID can neither view nor consent to it, so an account switch in
   * the browser cannot silently approve under whoever is signed in at POST.
   */
  async view(pid: string, requestId: string): Promise<ConsentView> {
    const request = await this.prisma.mcpOAuthRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException("Authorization request not found");
    if (request.status !== "pending" || request.consumedAt || request.expiresAt <= new Date()) {
      throw new ForbiddenException("Authorization request is no longer pending");
    }
    if (request.viewedPid && request.viewedPid !== pid) {
      throw new ForbiddenException("Authorization request is no longer pending");
    }
    const now = new Date();
    const bound = await this.prisma.mcpOAuthRequest.updateMany({
      where: {
        id: request.id,
        status: "pending",
        consumedAt: null,
        expiresAt: { gt: now },
        OR: [{ viewedPid: null }, { viewedPid: pid }],
      },
      data: { viewedPid: pid, viewedAt: now },
    });
    if (bound.count === 0) throw new ForbiddenException("Authorization request is no longer pending");
    const client = this.client(request.clientId);
    const accounts = await this.prisma.chainAccount.findMany({
      where: { pid, chain: { namespace: "eip155" } },
      include: { chain: true },
      orderBy: { createdAt: "asc" },
    });
    return {
      pid,
      environment: this.environment(),
      clientId: client.clientId,
      clientName: client.name,
      resource: request.resource,
      scopes: request.scopes as McpScope[],
      redirectUri: request.redirectUri,
      expiresAt: request.expiresAt.toISOString(),
      accounts: accounts.map((a) => ({
        id: a.id,
        chainId: Number(a.chain.reference) || 0,
        address: a.address,
        status: a.status,
      })),
    };
  }

  /**
   * Consume a pending request. Approval mints a single-use code; denial returns
   * the client's own redirect with `error=access_denied`. Either way the row is
   * gone for good (compare-and-set, so a double click cannot mint two codes).
   */
  async consent(
    pid: string,
    requestId: string,
    decision: "approve" | "deny",
    accountIds: string[] = [],
  ): Promise<{ redirectTo: string }> {
    const request = await this.prisma.mcpOAuthRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException("Authorization request not found");
    if (request.status !== "pending" || request.consumedAt || request.expiresAt <= new Date()) {
      throw new ForbiddenException("Authorization request is no longer pending");
    }
    // L1: consent must come from the PID that actually viewed the request.
    if (request.viewedPid !== pid) {
      throw new ConflictException(
        "This authorization request was not opened under the current account; reload the consent screen",
      );
    }
    const selected = decision === "approve" ? await this.ownedAccounts(pid, accountIds) : [];

    const consumed = await this.prisma.mcpOAuthRequest.updateMany({
      where: { id: request.id, status: "pending", viewedPid: pid, consumedAt: null, expiresAt: { gt: new Date() } },
      data: { status: decision === "approve" ? "approved" : "denied", consumedAt: new Date() },
    });
    if (consumed.count === 0) throw new ForbiddenException("Authorization request is no longer pending");

    const redirect = new URL(request.redirectUri);
    if (decision === "deny") {
      redirect.searchParams.set("error", "access_denied");
    } else {
      const code = randomBytes(32).toString("base64url");
      await this.prisma.mcpOAuthCode.create({
        data: {
          codeHash: sha256(code),
          pid,
          clientId: request.clientId,
          redirectUri: request.redirectUri,
          resource: request.resource,
          scopes: request.scopes,
          accountIds: selected,
          codeChallenge: request.codeChallenge,
          expiresAt: new Date(Date.now() + parseTtlMs(MCP_CODE_TTL, "MCP_CODE_TTL")),
        },
      });
      redirect.searchParams.set("code", code);
      await this.security.log(pid, "oauth.code.issued", { clientId: request.clientId });
    }
    if (request.state) redirect.searchParams.set("state", request.state);
    redirect.searchParams.set("iss", this.issuerUrl());
    return { redirectTo: redirect.toString() };
  }

  /** `POST /oauth/token` — authorization_code and refresh_token grants only. */
  async token(body: Record<string, string | undefined>): Promise<McpTokenResponse> {
    if (body.grant_type === "authorization_code") return this.exchangeCode(body);
    if (body.grant_type === "refresh_token") return this.rotate(body);
    throw new OAuthError("unsupported_grant_type", "Only authorization_code and refresh_token");
  }

  async listGrants(pid: string): Promise<McpGrantView[]> {
    const clients = this.currentClients();
    const grants = await this.prisma.mcpOAuthGrant.findMany({
      where: { pid, status: "active" },
      orderBy: { createdAt: "desc" },
    });
    return grants.map((g) => ({
      id: g.id,
      clientId: g.clientId,
      clientName: clients.find((c) => c.clientId === g.clientId)?.name ?? g.clientId,
      resource: g.resource,
      scopes: g.scopes,
      accountIds: g.accountIds,
      lastUsedAt: g.lastUsedAt,
      createdAt: g.createdAt,
    }));
  }

  /** Revoking a grant ends every refresh token with it; live access tokens die at their TTL. */
  async revokeGrant(pid: string, id: string): Promise<void> {
    const grant = await this.prisma.mcpOAuthGrant.findFirst({ where: { id, pid, status: "active" } });
    if (!grant) return;
    await this.prisma.mcpOAuthGrant.update({ where: { id: grant.id }, data: { status: "revoked", revokedAt: new Date() } });
    await this.prisma.mcpOAuthRefreshToken.updateMany({
      where: { grantId: grant.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.security.log(pid, "oauth.grant.revoked", { grantId: grant.id, clientId: grant.clientId });
  }

  // ---- internals -------------------------------------------------------

  private async exchangeCode(body: Record<string, string | undefined>): Promise<McpTokenResponse> {
    const { code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier } = body;
    if (!code || !redirectUri || !clientId || !verifier) {
      throw new OAuthError("invalid_request", "code, redirect_uri, client_id and code_verifier are required");
    }
    const client = this.client(clientId);
    const row = await this.prisma.mcpOAuthCode.findUnique({ where: { codeHash: sha256(code) } });
    // Unknown, consumed, expired, or bound elsewhere — one uniform error, no oracle.
    if (!row || row.consumedAt || row.expiresAt <= new Date()) throw new OAuthError("invalid_grant", "Code is not valid");
    // `resource` is re-checked too: a config change must expire old codes rather
    // than mint a token whose audience is a URL this server no longer serves.
    if (row.clientId !== client.clientId || row.redirectUri !== redirectUri || row.resource !== this.resource) {
      throw new OAuthError("invalid_grant", "Code is not valid");
    }
    if (body.resource !== undefined && body.resource.replace(/\/+$/, "") !== this.resource) {
      throw new OAuthError("invalid_grant", "Code is not valid");
    }
    if (!pkceVerifyS256(verifier, row.codeChallenge)) throw new OAuthError("invalid_grant", "Code is not valid");
    // M1: a code issued under an identity that was later deleted/suspended
    // must not mint a grant, even if the code row was not invalidated.
    if (!(await this.identityActive(row.pid))) throw new OAuthError("invalid_grant", "Code is not valid");

    const consumed = await this.prisma.mcpOAuthCode.updateMany({
      where: { id: row.id, consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    });
    if (consumed.count === 0) throw new OAuthError("invalid_grant", "Code is not valid");

    const grant = await this.prisma.mcpOAuthGrant.create({
      data: {
        pid: row.pid,
        clientId: row.clientId,
        resource: row.resource,
        scopes: row.scopes,
        accountIds: row.accountIds,
      },
    });
    await this.security.log(row.pid, "oauth.grant.issued", { grantId: grant.id, clientId: grant.clientId });
    return this.mint(grant, grant.scopes as McpScope[]);
  }

  /**
   * Rotation with reuse detection: a refresh token is single use, and presenting
   * a rotated one means the token leaked — the whole grant is revoked rather
   * than handing a second party a fresh credential.
   */
  private async rotate(body: Record<string, string | undefined>): Promise<McpTokenResponse> {
    const rawToken = body.refresh_token;
    if (!rawToken) throw new OAuthError("invalid_request", "refresh_token is required");
    const row = await this.prisma.mcpOAuthRefreshToken.findUnique({
      where: { tokenHash: sha256(rawToken) },
      include: { grant: true },
    });
    if (!row) throw new OAuthError("invalid_grant", "Refresh token is not valid");
    if (row.rotatedAt || row.revokedAt) {
      await this.revokeGrant(row.grant.pid, row.grantId);
      await this.security.log(row.grant.pid, "oauth.grant.replay", { grantId: row.grantId });
      throw new OAuthError("invalid_grant", "Refresh token is not valid");
    }
    if (row.expiresAt <= new Date() || row.grant.status !== "active" || row.grant.resource !== this.resource) {
      throw new OAuthError("invalid_grant", "Refresh token is not valid");
    }
    // M3: deregistering the client ends its refresh family fail-safe — the grant
    // is revoked so a later re-registration cannot revive old credentials.
    if (!this.isClientEnabled(row.grant.clientId)) {
      await this.revokeGrant(row.grant.pid, row.grantId);
      throw new OAuthError("invalid_grant", "Refresh token is not valid");
    }
    // M1: a deleted/suspended identity cannot keep rotating its refresh family.
    if (!(await this.identityActive(row.grant.pid))) {
      await this.revokeGrant(row.grant.pid, row.grantId);
      throw new OAuthError("invalid_grant", "Refresh token is not valid");
    }
    // Caller-supplied bindings must agree with the grant; never silently ignore.
    if (body.client_id !== undefined && body.client_id !== row.grant.clientId) {
      throw new OAuthError("invalid_grant", "Refresh token is not valid");
    }
    if (body.resource !== undefined && body.resource.replace(/\/+$/, "") !== this.resource) {
      throw new OAuthError("invalid_grant", "Refresh token is not valid");
    }
    let scopes = row.grant.scopes as McpScope[];
    const requestedScope = body.scope?.trim();
    if (requestedScope) {
      let narrowed: McpScope[];
      try {
        narrowed = parseScope(requestedScope);
      } catch {
        throw new OAuthError("invalid_scope", "Requested scope is not valid");
      }
      if (narrowed.some((scope) => !scopes.includes(scope))) {
        throw new OAuthError("invalid_scope", "Requested scope exceeds the grant");
      }
      scopes = narrowed;
    }
    const rotated = await this.prisma.mcpOAuthRefreshToken.updateMany({
      where: { id: row.id, rotatedAt: null, revokedAt: null },
      data: { rotatedAt: new Date() },
    });
    if (rotated.count === 0) {
      await this.revokeGrant(row.grant.pid, row.grantId);
      await this.security.log(row.grant.pid, "oauth.grant.replay", { grantId: row.grantId });
      throw new OAuthError("invalid_grant", "Refresh token is not valid");
    }
    // The grant is the live truth: revoking or narrowing it applies to the next token.
    return this.mint(row.grant, scopes);
  }

  private async identityActive(pid: string): Promise<boolean> {
    const identity = await this.prisma.identity.findUnique({ where: { pid }, select: { status: true } });
    return identity?.status === "active";
  }

  private async mint(
    grant: { id: string; pid: string; clientId: string; resource: string; accountIds: string[] },
    scopes: McpScope[],
  ): Promise<McpTokenResponse> {
    const accessToken = await this.jwt.signAsync(
      {
        sub: grant.pid,
        type: "access",
        grantId: grant.id,
        clientId: grant.clientId,
        scope: scopes.join(" "),
        accounts: grant.accountIds,
      },
      {
        secret: this.config.getOrThrow<string>("JWT_ACCESS_SECRET"),
        expiresIn: ttlSeconds(MCP_ACCESS_TTL, "MCP_ACCESS_TTL"),
        issuer: JWT_ISSUER,
        // RFC 8707 resource binding: the token is only valid for /mcp.
        audience: grant.resource,
      },
    );
    const refreshToken = randomBytes(32).toString("base64url");
    await this.prisma.mcpOAuthRefreshToken.create({
      data: {
        tokenHash: sha256(refreshToken),
        grantId: grant.id,
        expiresAt: new Date(Date.now() + parseTtlMs(MCP_REFRESH_TTL, "MCP_REFRESH_TTL")),
      },
    });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ttlSeconds(MCP_ACCESS_TTL, "MCP_ACCESS_TTL"),
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }

  /** Account ids must belong to the consenting PID and be EVM accounts. */
  private async ownedAccounts(pid: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const unique = [...new Set(ids)];
    const found = await this.prisma.chainAccount.findMany({
      where: { pid, id: { in: unique }, chain: { namespace: "eip155" } },
      select: { id: true },
    });
    if (found.length !== unique.length) throw new BadRequestException("accountIds must be your own EVM accounts");
    return unique;
  }
}

