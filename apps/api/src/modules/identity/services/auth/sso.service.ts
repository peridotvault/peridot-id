// One-time SSO exchange codes. Issued after a successful Google/passkey login when a
// relying party on a *different* origin asked to be returned to (e.g. Live2Dev). The code
// travels in the redirect URL, then is exchanged server-to-server — no cross-site cookie
// sharing. Single-use, short TTL, bound to the issuing identity.

import { BadRequestException, Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { SecurityEventService } from "../../../../shared/security/security-event.service";
import {
  SSO_EXCHANGE_TOKEN_TTL,
  SSO_REFRESH_TOKEN_TTL,
  resolveServiceUrls,
  serviceOrigins,
  testnetApiBase,
  JWT_AUD_RP_REFRESH,
  JWT_AUD_SSO,
  JWT_ISSUER,
  parseTtlMs,
  ttlSeconds,
} from "../../../../shared/app-config";
import { PidAppsService } from "./apps.service";
import { lockIdentityRow } from "../identity/identity.service";
import { rpScope } from "../../../../shared/rp-scope";
import { UsageService } from "../usage/usage.service";

// Single-use SSO exchange code TTL (ANT-368: 60s, was 5min — bounds the
// window a leaked redirect URL carrying a pid_code stays usable).
export const CODE_TTL_MS = 60 * 1000;

/** PKCE (ANT-284): S256 only. `plain` is rejected — it saves nothing over the wire. */
export const PKCE_METHOD_S256 = "S256";
const CODE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const CODE_VERIFIER_RE = /^[A-Za-z0-9_~.-]{43,128}$/;

/** S256 challenge for a verifier (RFC 7636 §4.2). */
export function pkceS256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/** True when the verifier matches the stored S256 challenge (constant-time). */
export function pkceVerifyS256(verifier: string, challenge: string): boolean {
  if (!CODE_VERIFIER_RE.test(verifier) || !CODE_CHALLENGE_RE.test(challenge)) return false;
  const expected = pkceS256Challenge(verifier);
  const a = Buffer.from(expected, "ascii");
  const b = Buffer.from(challenge, "ascii");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Machine-readable SSO code failure causes (ANT-693). The public exchange
 * error stays uniform (`sso_code_invalid`) so callers can't probe which check
 * failed (no oracle for code scanners); the reason is server-log-only and
 * travels with a per-request correlation id for sandbox debugging. */
export type SsoCodeFailureReason =
  | "unknown_or_consumed"
  | "expired"
  | "redirect_mismatch"
  | "pkce_mismatch"
  | "pkce_confusion"
  | "client_mismatch"
  | "app_unknown"
  | "secret_invalid"
  | "unverified_no_consent"
  | "replay";

export class SsoCodeInvalidError extends Error {
  readonly reason: SsoCodeFailureReason;
  constructor(reason: SsoCodeFailureReason) {
    super("sso_code_invalid");
    this.name = "SsoCodeInvalidError";
    this.reason = reason;
  }
}

export interface SsoIdentity {
  pid: string;
  /** @deprecated one-release shim for relying parties — identical to `pid`, removed next release. */
  identityId: string;
  profile: { displayName: string | null; avatarUrl: string | null };
  /** Only the credential that actually signed in (M3: not every linked provider). */
  credentials: { provider: string; email: string | null }[];
  /**
   * App-scoped bearer token for the relying party's backend to call PeridotID
   * read APIs (e.g. GET /v1/fiat/balance) on the identity's behalf. Never sent
   * to the browser by the RP. TTL hardcoded via app-config SSO_EXCHANGE_TOKEN_TTL (ANT-184).
   */
  accessToken: string;
  /** accessToken lifetime in seconds (for RP-side caching). */
  expiresIn: number;
  /**
   * Server-held refresh token (audience `pid-rp-refresh`) — the RP stores it
   * next to the bearer and rotates it at `POST /v1/auth/rp/refresh`. Sliding
   * 30d, so the RP session lasts as long as the RP keeps refreshing.
   */
  refreshToken: string;
  /** refreshToken lifetime in seconds. */
  refreshExpiresIn: number;
}

/** Rotated RP credentials (same shape minus the identity profile). */
export interface SsoRefreshResult {
  pid: string;
  /** @deprecated one-release shim for relying parties — identical to `pid`. */
  identityId: string;
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresIn: number;
}

export { rpScope };

/** Validated cross-domain return target: where to redirect + which app asked.
 * `isVerified` mirrors the app's operator-verified flag (H4): auto-issue login
 * paths must NOT mint pid_codes for unverified non-loopback apps — the user
 * must go through the explicit consent step (POST /v1/auth/authorize) which
 * surfaces appInfo (name + isVerified) first. First-party (no clientId) and
 * loopback targets are trusted by topology and report true. */
export interface ResolvedReturnTo {
  redirectTo: string;
  clientId?: string;
  /**
   * Client id of a testnet app (no row on mainnet, so the code is minted
   * unbound). Carried through tickets/challenges/state so every later resolve
   * re-validates the origin against the testnet registry.
   */
  unboundClientId?: string;
  isVerified: boolean;
}

function validHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Loopback return targets are inherently safe and need no registration (same rule as
 * Google/Auth0: any port, any path). A pid_code redirected to the victim's *own*
 * machine can only be received there — a remote attacker gains nothing — so this can
 * never be abused the way an open redirector to arbitrary hosts could.
 */
export function isLoopbackReturnTo(returnTo: string): boolean {
  try {
    const parsed = new URL(returnTo);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

/**
 * True for hosts only reachable from the caller's own machine or LAN: loopback
 * plus literal RFC1918 / IPv6 ULA / link-local addresses. Same rationale as
 * loopback — a `pid_code` delivered to `http://192.168.1.20:3001` is useless to
 * a remote attacker, and requiring registration would break the everyday
 * "test the dapp from my phone on the dev server" flow. Literal addresses only:
 * a hostname that merely resolves to a private IP is still rejected, so DNS
 * rebinding and public redirectors gain nothing.
 */
export function isTopologySafeReturnTo(returnTo: string): boolean {
  if (isLoopbackReturnTo(returnTo)) return true;
  let host: string;
  try {
    const parsed = new URL(returnTo);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  if (host.includes(":")) {
    // IPv6: ULA fc00::/7 and link-local fe80::/10.
    return /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
  }
  const octets = host.split(".");
  if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) > 255)) return false;
  const [a, b] = octets.map(Number);
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** Origin key for a grant (revocation granularity). Callers only pass validated http(s) URLs. */
function grantOrigin(redirectTo: string): string {
  return new URL(redirectTo).origin;
}

/** Active app connection as listed to the identity owner. */
export interface SsoGrantView {
  id: string;
  origin: string;
  clientId: string | null;
  name: string | null;
  isVerified: boolean;
  firstSeenAt: Date;
  lastUsedAt: Date;
}
/** Opaque Google `state` carrying returnTo (+ optional clientId + PKCE challenge).
 *  Plain returnTo strings (pre-client_id clients like Live2Dev) decode via the fallback. */
export function encodeState(returnTo: string, clientId?: string, codeChallenge?: string): string {
  if (!clientId && !codeChallenge) return returnTo;
  return Buffer.from(
    JSON.stringify({
      r: returnTo,
      ...(clientId ? { c: clientId } : {}),
      ...(codeChallenge ? { ch: codeChallenge } : {}),
    }),
    "utf8",
  ).toString("base64url");
}

export function decodeState(state: string): { returnTo: string; clientId?: string; codeChallenge?: string } {
  try {
    const parsed = JSON.parse(Buffer.from(state, "base64url").toString("utf8")) as {
      r?: unknown;
      c?: unknown;
      ch?: unknown;
    };
    if (typeof parsed?.r === "string") {
      return {
        returnTo: parsed.r,
        clientId: typeof parsed.c === "string" ? parsed.c : undefined,
        codeChallenge: typeof parsed.ch === "string" ? parsed.ch : undefined,
      };
    }
  } catch {
    // not encoded — fall through to the legacy plain-returnTo form
  }
  return { returnTo: state };
}

/** IdentityCredential.provider values that can be the actual sign-in method. */
function signInCredentialProviders(method: string | null): string[] {
  switch (method) {
    case "google":
      return ["google"];
    case "email":
      return ["email"];
    case "solana":
    case "phantom":
      return ["solana"];
    case "evm":
    case "metamask":
      return ["evm"];
    default:
      // passkey (authority, not an IdentityCredential) or unknown: no linked email.
      return [];
  }
}

@Injectable()
export class SsoService {
  private readonly logger = new Logger(SsoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly security: SecurityEventService,
    private readonly apps: PidAppsService,
    private readonly jwt: JwtService,
    private readonly usage: UsageService,
  ) {}

  /**
   * Allowed origins for cross-domain redirects (e.g. Live2Dev). The ONE
   * service-URL set is always included (first-party needs no maintenance);
   * CLIENT_REDIRECT_ALLOWLIST stays additive for third-party relying parties
   * (the real per-env edge — external hosts we don't own).
   */
  allowlist(): string[] {
    const get = (key: string, def?: string): unknown => this.config.get(key, def);
    const firstParty = serviceOrigins(resolveServiceUrls(get));
    return [
      ...new Set([
        ...firstParty,
        ...(this.config.get<string>("CLIENT_REDIRECT_ALLOWLIST", "") ?? "")
          .split(",")
          .map((s) => s.trim().replace(/\/+$/, ""))
          .filter(Boolean),
      ]),
    ];
  }

  /** True when `returnTo` is an allowed origin + any path. */
  isAllowedReturnTo(returnTo: string | undefined): boolean {
    if (!returnTo) return false;
    try {
      const parsed = new URL(returnTo);
      const origin = parsed.origin;
      if (!["http:", "https:"].includes(parsed.protocol)) return false;
      return this.allowlist().includes(origin);
    } catch {
      return false;
    }
  }

  /**
   * Validate a cross-domain return target. Loopback URLs are always allowed (no
   * registration needed — safe by network topology). With a clientId the app
   * must still exist and (for non-loopback) the returnTo's origin must be in
   * the app's managed allowed-origins list (the exact return URL is passed in
   * code at login time); without one, fall back to the global origin
   * allowlist. Unknown clientIds are rejected even on loopback (ANT-284):
   * otherwise any party could mint codes bound to an arbitrary client_id the
   * real app could never exchange. Returns null when rejected. Arbitrary
   * hosts are NEVER allowed (open-redirector identity theft) — register them
   * via POST /v1/apps instead.
   *
   * H4: the resolved target carries the app's `isVerified` flag. Loopback and
   * first-party (no clientId) targets report true — loopback is safe by
   * topology (a code sent to the victim's own machine is unusable remotely),
   * and the global allowlist is operator-controlled. Callers gating auto-issue
   * login paths must reject unverified non-loopback apps (see
   * requireVerifiedForAutoIssue); the explicit consent endpoint
   * (POST /v1/auth/authorize) is the only path that may mint for them.
   */
  /**
   * Apps registered on the testnet stack live in its own DB (the two stacks
   * share no DB). The testnet public app-info endpoint is the authoritative
   * (clientId, origin) check for them, so a developer running a testnet app on
   * any domain can log in — not just loopback or the operator allowlist.
   * "absent" and "unavailable" stay distinct: loopback dev must not break when
   * the testnet stack is unreachable, while a definitive 404 keeps a disabled
   * app disabled.
   */
  private async testnetApp(
    clientId: string,
    origin: string,
  ): Promise<{ kind: "found"; isVerified: boolean } | { kind: "absent" } | { kind: "unavailable" }> {
    const base = testnetApiBase((key, def) => this.config.get(key, def));
    if (!base) return { kind: "absent" };
    try {
      const res = await fetch(
        `${base}/v1/auth/app-info?clientId=${encodeURIComponent(clientId)}&origin=${encodeURIComponent(origin)}`,
        { signal: AbortSignal.timeout(3_000) },
      );
      if (res.status === 404) return { kind: "absent" };
      if (!res.ok) return { kind: "unavailable" };
      const body = (await res.json()) as { isVerified?: unknown };
      return { kind: "found", isVerified: body.isVerified === true };
    } catch {
      return { kind: "unavailable" };
    }
  }

  async resolveReturnTo(returnTo: string | undefined, clientId?: string): Promise<ResolvedReturnTo | null> {
    if (!returnTo || !validHttpUrl(returnTo)) return null;
    let origin = "";
    try {
      origin = new URL(returnTo).origin;
    } catch {
      return null;
    }
    const loopback = isTopologySafeReturnTo(returnTo);
    if (clientId) {
      const app = await this.apps.findActive(clientId);
      if (app) {
        if (loopback) {
          // Binding still recorded when supplied, so exchange rules stay uniform.
          // Machine/LAN targets report verified: the code lands on a host the
          // caller already controls, so a remote phisher gains nothing (H4 gate
          // exempts local dev).
          return { redirectTo: returnTo, clientId, isVerified: true };
        }
        if (!app.allowedOrigins.includes(origin)) return null;
        return { redirectTo: returnTo, clientId, isVerified: app.isVerified === true };
      }
      // Not a mainnet app: resolve against the testnet registry. Mainnet owns
      // no row for it, so the code stays unbound (fees/usage live on testnet).
      const peer = await this.testnetApp(clientId, origin);
      if (peer.kind === "found") {
        return { redirectTo: returnTo, unboundClientId: clientId, isVerified: loopback ? true : peer.isVerified };
      }
      if (loopback && peer.kind === "unavailable") {
        return { redirectTo: returnTo, unboundClientId: clientId, isVerified: true };
      }
      return null;
    }
    if (loopback) return { redirectTo: returnTo, isVerified: true };
    return this.isAllowedReturnTo(returnTo) ? { redirectTo: returnTo, isVerified: true } : null;
  }

  /**
   * H4 gate for silent (no-consent) code issuance. Full-login paths
   * (passkey/email/Google/claim) must call this after resolveReturnTo and
   * refuse to mint when it throws: unverified non-loopback apps only get codes
   * through the explicit consent endpoint (authorize), where the user has seen
   * the app's name + unverified warning. Throws a plain Error with a stable
   * code (`sso_consent_required`) — callers map it to 403.
   */
  requireVerifiedForAutoIssue(resolved: ResolvedReturnTo): void {
    if (resolved.clientId && !resolved.isVerified && !isTopologySafeReturnTo(resolved.redirectTo)) {
      throw new Error("sso_consent_required");
    }
  }

  /** Issue a single-use code bound to an identity (called right after login).
   * H4/PKCE: public clients (apps with no backend secret) MUST bind an S256
   * challenge at issue time — fail-closed at mint, not at exchange. The
   * controller forwards the client's `codeChallenge` on every issue path
   * (passkey/email/Google/claim/authorize); confidential clients and
   * first-party (no clientId) codes keep PKCE optional (secret / allowlist
   * binding already authenticates them). */
  async issue(
    pid: string,
    redirectTo: string,
    opts?: { clientId?: string; sessionId?: string; codeChallenge?: string; codeChallengeMethod?: string; method?: string },
  ): Promise<string> {
    // PKCE (ANT-284): public clients bind an S256 challenge at issue time.
    // Only S256 is accepted; `plain` and unknown methods are rejected here
    // (fail-closed at mint, not at exchange).
    let codeChallenge: string | null = null;
    let codeChallengeMethod: string | null = null;
    if (opts?.codeChallenge !== undefined) {
      const method = opts.codeChallengeMethod ?? PKCE_METHOD_S256;
      if (method !== PKCE_METHOD_S256 || !CODE_CHALLENGE_RE.test(opts.codeChallenge)) {
        throw new BadRequestException("sso_pkce_invalid");
      }
      codeChallenge = opts.codeChallenge;
      codeChallengeMethod = PKCE_METHOD_S256;
    } else if (opts?.codeChallengeMethod !== undefined) {
      throw new BadRequestException("sso_pkce_invalid");
    }
    // H4 (ANT-799, subsumes ANT-802 M5): a public-client code without a
    // challenge is unusable at exchange (see consume), so minting one only
    // creates confusion — reject here with the same stable code (400, not
    // 500: the controllers match on the message for friendly mapping).
    // Unknown/disabled apps are rejected too: resolveReturnTo already gates
    // them, this is defense-in-depth for direct issue() callers.
    if (opts?.clientId) {
      const app = await this.apps.findActive(opts.clientId);
      if (!app) throw new Error("sso_app_unknown");
      // Developer switch (dashboard → Integrations): an app can refuse a login
      // method. Enforced at code mint so a stale login page cannot bypass it.
      // Missing column (pre-migration/test double) means every method on.
      const enabled: string[] | undefined = (app as { loginMethods?: string[] }).loginMethods;
      // No method context = cannot evaluate the app's switches. Fail closed
      // rather than minting a code that bypasses them (session reuse, old
      // clients). Fresh logins always carry the authenticating provider.
      if (!opts.method) {
        throw new BadRequestException("Authentication method context is required — sign in again.");
      }
      if (Array.isArray(enabled) && !enabled.includes(opts.method)) {
        throw new BadRequestException("This login method is disabled for this app.");
      }
      if (!app.clientSecretHash && codeChallenge === null) {
        throw new BadRequestException("sso_pkce_invalid");
      }
    }
    const code = randomBytes(24).toString("base64url");
    await this.prisma.ssoCode.create({
      data: {
        code,
        pid,
        sessionId: opts?.sessionId ?? null,
        redirectTo,
        clientId: opts?.clientId ?? null,
        providerCode: opts?.method ?? null,
        ...(codeChallenge ? { codeChallenge, codeChallengeMethod } : {}),
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    await this.security.log(pid, "sso.code.issued", { redirectTo });
    // Total MAU: an app-bound login completed (Web2 or wallet). Wallet logins
    // already recorded their Web3 event; this row just proves the month's PID.
    if (opts?.clientId) await this.usage.recordAppLogin(opts.clientId, pid);
    return code;
  }

  /** Consume a code and return the identity payload for the relying party. */
  async consume(
    code: string,
    redirectUri: string,
    clientId?: string,
    clientSecret?: string,
    codeVerifier?: string,
  ): Promise<SsoIdentity> {
    const row = await this.prisma.ssoCode.findUnique({ where: { code } });
    if (!row || row.consumedAt) {
      throw new SsoCodeInvalidError("unknown_or_consumed");
    }
    if (row.expiresAt < new Date()) {
      throw new SsoCodeInvalidError("expired");
    }
    // OAuth-style redirect binding (M1): the RP must present the exact
    // redirect_uri the code was issued for. Missing/mismatched yields the
    // same uniform error as an unknown code — no oracle for code scanners.
    if (!redirectUri || row.redirectTo !== redirectUri) {
      throw new SsoCodeInvalidError("redirect_mismatch");
    }
    // PKCE verification (ANT-284): a challenged code only exchanges with its
    // verifier; an unchallenged code must not carry one (confusion guard).
    // Same uniform error either way — no oracle for challenge scanners.
    if (row.codeChallenge) {
      if (!codeVerifier || row.codeChallengeMethod !== PKCE_METHOD_S256 || !pkceVerifyS256(codeVerifier, row.codeChallenge)) {
        throw new SsoCodeInvalidError("pkce_mismatch");
      }
    } else if (codeVerifier) {
      throw new SsoCodeInvalidError("pkce_confusion");
    }
    // Codes bound to an app only exchange with the same client_id — and with a
    // valid (unexpired) secret when one is set (confidential clients).
    // Uniform error, no oracle.
    if (row.clientId) {
      if (row.clientId !== clientId) throw new SsoCodeInvalidError("client_mismatch");
      const app = await this.apps.findActive(row.clientId);
      if (!app) throw new SsoCodeInvalidError("app_unknown");
      if (!this.apps.clientSecretValid(app, clientSecret ?? "")) {
        throw new SsoCodeInvalidError("secret_invalid");
      }
      // H4 defense-in-depth (ANT-799): pre-fix codes for public or unverified
      // apps carry no challenge. Public clients must always use PKCE, and
      // unverified non-loopback apps may only be issued through the explicit
      // consent endpoint (which enforces PKCE) — so a challengeless code on
      // either path is a legacy/confused issuance and must not exchange.
      // Same uniform error either way — no oracle.
      const isPublic = !app.clientSecretHash;
      const loopback = isTopologySafeReturnTo(row.redirectTo);
      if (!row.codeChallenge && (isPublic || (!app.isVerified && !loopback))) {
        throw new SsoCodeInvalidError(isPublic ? "pkce_mismatch" : "unverified_no_consent");
      }
    }

    // Double-consume guard: mark consumed before returning identity.
    const updated = await this.prisma.ssoCode.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (updated.count === 0) throw new SsoCodeInvalidError("replay");

    // A fresh full login records (or heals) the origin's grant: exchanging a code
    // is explicit re-consent. The one-tap `authorize` path stays blocked while
    // revoked (see AuthController) — healing only happens here.
    const origin = grantOrigin(row.redirectTo);
    await this.prisma.ssoGrant.upsert({
      where: { pid_origin: { pid: row.pid, origin } },
      create: { pid: row.pid, origin, clientId: row.clientId },
      update: {
        lastUsedAt: new Date(),
        revokedAt: null,
        ...(row.clientId ? { clientId: row.clientId } : {}),
      },
    });

    // M3: the RP receives only the credential that actually authenticated this
    // sign-in (its provider/email) — never every linked provider/email.
    const signInProviders = signInCredentialProviders(row.providerCode);
    const [profile, credentials] = await Promise.all([
      this.prisma.profile.findUnique({ where: { pid: row.pid } }),
      signInProviders.length
        ? this.prisma.identityCredential.findMany({
            where: { pid: row.pid, provider: { in: signInProviders } },
            select: { provider: true, email: true },
          })
        : Promise.resolve([]),
    ]);

    await this.security.log(row.pid, "sso.code.consumed", {});

    // App-scoped bearer for the RP backend. M3 default least privilege:
    // identity/profile only (no balance/ledger/credential reads). The RP keeps
    // it server-side; the browser only ever sees the RP's own session.
    const access = await this.mintSsoAccess(row.pid, row.clientId);
    // Sliding refresh credential: the 24h bearer is renewed without the user
    // until the RP stops refreshing (or the owner disconnects the app).
    const refresh = await this.issueRpSession(row.pid, rpScope(origin), row.providerCode ?? null, row.clientId, undefined, undefined);

    if (row.clientId) await this.usage.recordSuccessfulLogin(row.clientId, row.pid, row.id, row.providerCode ?? null);

    return {
      pid: row.pid,
      identityId: row.pid,
      profile: { displayName: profile?.displayName ?? null, avatarUrl: profile?.avatarUrl ?? null },
      credentials,
      accessToken: access.accessToken,
      expiresIn: access.expiresIn,
      refreshToken: refresh.refreshToken,
      refreshExpiresIn: refresh.expiresIn,
    };
  }

  /**
   * Rotate an RP session: verify the refresh token, revoke the presented
   * session row, and mint a fresh bearer + refresh token on the same device.
   * Deliberately has no absolute family cap — the credential lives in the RP's
   * backend, not on a user device, so device-theft caps do not apply; it ends
   * on logout, "Disconnect app", or a global sign-out (revoked rows 401 here).
   */
  async refreshRpSession(refreshToken: string): Promise<SsoRefreshResult> {
    let payload: { sub?: string; jti?: string; type?: string; app?: string };
    try {
      payload = await this.jwt.verifyAsync<{ sub?: string; jti?: string; type?: string; app?: string }>(refreshToken, {
        secret: this.config.getOrThrow<string>("JWT_REFRESH_SECRET"),
        issuer: JWT_ISSUER,
        audience: JWT_AUD_RP_REFRESH,
        algorithms: ["HS256"],
      });
    } catch {
      throw new UnauthorizedException("Invalid refresh token");
    }
    if (payload.type !== "refresh" || !payload.sub || !payload.jti) {
      throw new UnauthorizedException("Invalid refresh token");
    }
    const pid = payload.sub;
    const jti = payload.jti;
    const now = new Date();
    // M1: rotation is one transaction serialized on the identity row, so a
    // concurrent second rotation cannot mint a second live branch and a
    // family/global revoke cannot miss an in-flight successor.
    const outcome = await this.prisma.$transaction(async (tx): Promise<
      | { error: UnauthorizedException; reuse?: { pid: string; deviceId: string; jti: string; scope: string } }
      | { result: SsoRefreshResult }
    > => {
      await lockIdentityRow(tx, pid);
      const session = await tx.session.findUnique({
        where: { id: jti },
        include: { device: true },
      });
      // Only RP sessions rotate here — a first-party cookie refresh token
      // presented by mistake fails closed (it has no `rp_` scope).
      if (!session || !session.scope?.startsWith("rp_")) throw new UnauthorizedException("Invalid refresh token");
      const invalid = new UnauthorizedException("Refresh token revoked");
      if (session.revokedAt) {
        // Replay of a rotated token: revoke the whole app session family.
        await tx.session.updateMany({
          where: { deviceId: session.deviceId },
          data: { revokedAt: now },
        });
        return { error: invalid, reuse: { pid: session.device.pid, deviceId: session.deviceId, jti, scope: session.scope } };
      }
      if (session.expiresAt <= now) return { error: invalid };

      // M4: disabling an app ends its RP refresh authority immediately. Check
      // live app state inside the lock before rotating.
      if (payload.app) {
        const app = await tx.pidApp.findUnique({ where: { clientId: payload.app }, select: { isActive: true } });
        if (!app || !app.isActive) {
          await tx.session.updateMany({
            where: { deviceId: session.deviceId, revokedAt: null },
            data: { revokedAt: now },
          });
          return { error: invalid };
        }
      }

      const consumed = await tx.session.updateMany({
        where: { id: jti, revokedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now },
      });
      if (consumed.count !== 1) {
        await tx.session.updateMany({
          where: { deviceId: session.deviceId, revokedAt: null },
          data: { revokedAt: now },
        });
        return { error: invalid, reuse: { pid: session.device.pid, deviceId: session.deviceId, jti, scope: session.scope } };
      }

      const access = await this.mintSsoAccess(pid, payload.app ?? null);
      const next = await this.issueRpSession(
        pid,
        session.scope,
        session.device.authMethod,
        payload.app ?? null,
        session.deviceId,
        jti,
        tx,
      );
      return {
        result: {
          pid,
          identityId: pid,
          accessToken: access.accessToken,
          expiresIn: access.expiresIn,
          refreshToken: next.refreshToken,
          refreshExpiresIn: next.expiresIn,
        },
      };
    });
    if ("error" in outcome) {
      if (outcome.reuse) {
        await this.security.log(outcome.reuse.pid, "refresh.reuse_detected", {
          deviceId: outcome.reuse.deviceId,
          jti: outcome.reuse.jti,
          scope: outcome.reuse.scope,
        });
      }
      throw outcome.error;
    }
    return outcome.result;
  }

  private async mintSsoAccess(pid: string, clientId?: string | null): Promise<{ accessToken: string; expiresIn: number }> {
    const ttl = SSO_EXCHANGE_TOKEN_TTL;
    const accessToken = await this.jwt.signAsync(
      // scope:"read" — GET only, and JwtAuthGuard additionally restricts the
      // SSO audience to the identity/profile allowlist (M3).
      { sub: pid, type: "access", scope: "read", ...(clientId ? { app: clientId } : {}) },
      {
        secret: this.config.getOrThrow<string>("JWT_ACCESS_SECRET"),
        expiresIn: ttl,
        issuer: JWT_ISSUER,
        audience: JWT_AUD_SSO,
      },
    );
    return { accessToken, expiresIn: ttlSeconds(ttl, "SSO_EXCHANGE_TOKEN_TTL") };
  }

  /** Sign an RP refresh token and persist its session row (no cookies — server-held). */
  private async issueRpSession(
    pid: string,
    scope: string,
    authMethod: string | null,
    clientId?: string | null,
    deviceId?: string,
    rotatedFrom?: string,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<{ refreshToken: string; expiresIn: number }> {
    const jti = randomUUID();
    const refreshToken = await this.jwt.signAsync(
      { sub: pid, jti, type: "refresh", ...(clientId ? { app: clientId } : {}) },
      {
        secret: this.config.getOrThrow<string>("JWT_REFRESH_SECRET"),
        expiresIn: SSO_REFRESH_TOKEN_TTL,
        issuer: JWT_ISSUER,
        audience: JWT_AUD_RP_REFRESH,
      },
    );
    let device = deviceId;
    if (!device) {
      const created = await db.device.create({ data: { pid, userAgent: null, authMethod } });
      device = created.id;
    } else {
      await db.device.update({ where: { id: device }, data: { lastSeenAt: new Date() } });
    }
    await db.session.create({
      data: {
        id: jti,
        deviceId: device,
        scope,
        rotatedFrom: rotatedFrom ?? null,
        expiresAt: new Date(Date.now() + parseTtlMs(SSO_REFRESH_TOKEN_TTL, "SSO_REFRESH_TOKEN_TTL")),
      },
    });
    return { refreshToken, expiresIn: ttlSeconds(SSO_REFRESH_TOKEN_TTL, "SSO_REFRESH_TOKEN_TTL") };
  }

  /** True when the identity revoked this origin (one-tap authorize stays blocked). */
  async isRevoked(pid: string, redirectTo: string): Promise<boolean> {
    let origin: string;
    try {
      origin = grantOrigin(redirectTo);
    } catch {
      return false;
    }
    const grant = await this.prisma.ssoGrant.findUnique({
      where: { pid_origin: { pid, origin } },
    });
    return !!grant?.revokedAt;
  }

  /** Active (non-revoked) app connections, most-recently-used first. */
  async listGrants(pid: string): Promise<SsoGrantView[]> {
    const grants = await this.prisma.ssoGrant.findMany({
      where: { pid, revokedAt: null },
      orderBy: { lastUsedAt: "desc" },
    });
    return Promise.all(
      grants.map(async (g) => {
        const app = g.clientId ? await this.apps.findActive(g.clientId).catch(() => null) : null;
        return {
          id: g.id,
          origin: g.origin,
          clientId: g.clientId,
          name: app?.name ?? null,
          isVerified: app?.isVerified ?? false,
          firstSeenAt: g.firstSeenAt,
          lastUsedAt: g.lastUsedAt,
        };
      }),
    );
  }

  /** Disconnect an origin: stops future one-tap issuance AND ends its RP
   *  sessions (refresh stops immediately; the current bearer dies at its TTL). */
  async revokeGrant(pid: string, id: string): Promise<void> {
    const grant = await this.prisma.ssoGrant.findUnique({ where: { id } });
    if (!grant || grant.pid !== pid) return;
    // M1: lock the identity row so an in-flight rotation cannot mint a
    // successor after this revoke's session sweep.
    await this.prisma.$transaction(async (tx) => {
      await lockIdentityRow(tx, pid);
      await tx.ssoGrant.updateMany({
        where: { id, pid },
        data: { revokedAt: new Date() },
      });
      await tx.session.updateMany({
        where: { device: { pid }, scope: rpScope(grant.origin), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }
}