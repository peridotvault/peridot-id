export interface LoginResponse {
  url: string;
}

/**
 * App login-method check shared by the API and the wallet UI, so the account
 * picker greys out exactly what the server would reject. A legacy session with
 * `method: "wallet"` (pre-connector-code) never matches: it must sign in again.
 */
export function loginMethodAllowed(
  method: string | null | undefined,
  enabled: readonly string[] | null | undefined,
): boolean {
  if (!method) return false;
  if (!Array.isArray(enabled)) return true;
  return enabled.includes(method);
}

export interface Session {
  id: string;
  /** App namespace of a first-party app session (`dashboard`); null/absent = the wallet's. */
  scope?: string | null;
  userAgent: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  expiresAt: string;
  isCurrent?: boolean;
}

/** Third-party site the identity signed in to ("App connections"). Revoking
 *  stops future sign-ins there; it cannot end the site's own session. */
export interface SsoGrant {
  id: string;
  origin: string;
  clientId: string | null;
  name: string | null;
  isVerified: boolean;
  firstSeenAt: string;
  lastUsedAt: string;
}

/** Identity payload returned by `POST /v1/auth/exchange` for cross-origin SSO. */
export interface ExchangeResult {
  /** Permanent PID (`<handle>@pid`) — treat as opaque, render as-is. */
  pid: string;
  /** @deprecated one-release shim — identical to `pid`, removed next release. */
  identityId: string;
  profile: { displayName: string | null; avatarUrl: string | null };
  credentials: { provider: string; email: string | null }[];
  /** App-scoped bearer for the RP backend to read PeridotID APIs. Keep server-side. */
  accessToken: string;
  /** accessToken lifetime in seconds. */
  expiresIn: number;
  /**
   * Server-held refresh token (never send it to the browser). Post it to
   * `POST /v1/auth/rp/refresh` before `refreshExpiresIn` to get a fresh bearer
   * + rotated refresh token — sessions last as long as the RP keeps refreshing.
   */
  refreshToken: string;
  /** refreshToken lifetime in seconds (sliding 30d, rotated per use). */
  refreshExpiresIn: number;
}

/** Rotated RP credentials: same bearer shape, no identity profile re-read. */
export interface RpRefreshResult {
  /** Permanent PID (`<handle>@pid`). */
  pid: string;
  /** @deprecated one-release shim — identical to `pid`, removed next release. */
  identityId: string;
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresIn: number;
}

/** WebAuthn registration ceremony (task 003). */
export interface RegisterStart {
  registrationId: string;
  options: Record<string, unknown>;
  isAdditional: boolean;
  approval: Record<string, unknown> | null;
}

/** WebAuthn authentication ceremony start (passkey login). */
export interface AuthenticateStart {
  authenticationId: string;
  options: Record<string, unknown>;
}

/** Chain namespace an external wallet login can prove. */
export type WalletNamespace = "solana" | "evm";

/** Short-lived proof-of-ownership challenge for an external wallet. */
export interface WalletChallenge {
  challengeId: string;
  /** Exact UTF-8 message the wallet must sign. */
  message: string;
  expiresAt: string;
  namespace: WalletNamespace;
  /** Normalized address: EVM lowercase, Solana base58 verbatim. */
  address: string;
}

/** One external wallet linked as a login credential. */
export interface LinkedWallet {
  id: string;
  namespace: WalletNamespace;
  address: string;
  /** Wallet provider code; null when linked before it was stored or unknown to the catalogue. */
  providerCode?: string | null;
  /** Wallet-reported display name (e.g. "Rabby Wallet"); null for legacy rows. */
  providerName?: string | null;
  linkedAt: string;
  lastLoginAt: string | null;
}
