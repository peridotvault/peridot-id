import { IsOptional, IsString, Matches, MinLength } from "class-validator";
import { Transform } from "class-transformer";
import { PID_HANDLE_REGEX, PID_REGEX } from "../../../../../shared/pid";
export class LoginDto {
  /** Cross-domain success origin to redirect back to after Google (allowlisted). */
  @IsOptional()
  @IsString()
  returnTo?: string;

  /** Registered third-party app this login is for (binds the pid_code to the app). */
  @IsOptional()
  @IsString()
  clientId?: string;

  /**
   * PKCE S256 challenge (H4/ANT-799): public clients must bind the minted
   * pid_code at login time; the verifier is presented at exchange. 43-128
   * base64url chars. Carried through the signed OAuth state to the callback.
   */
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{43,128}$/, { message: "Invalid code_challenge" })
  codeChallenge?: string;
}

export class ExchangeDto {
  @Matches(/^[A-Za-z0-9_-]{20,}$/, { message: "Invalid code" })
  code!: string;

  /**
   * OAuth-style `redirect_uri` binding: the exact redirect target the code
   * was issued for. Must equal the stored `redirectTo` byte-for-byte —
   * missing or mismatched yields 400 (no oracle).
   */
  @IsString()
  redirectUri!: string;

  /** Must match the client_id the code was issued for (when bound). */
  @IsOptional()
  @IsString()
  clientId?: string;

  /** Backend secret — required at exchange only when the bound app has one set. */
  @IsOptional()
  @IsString()
  clientSecret?: string;

  /**
   * PKCE verifier (ANT-284, mandatory for public clients per ANT-799):
   * required at exchange iff the code was issued with an S256 challenge
   * (public clients always are — issue() fails closed without one).
   * RFC 7636 §4.1 charset.
   */
  @IsOptional()
  @Matches(/^[A-Za-z0-9_~.-]{43,128}$/, { message: "Invalid code_verifier" })
  codeVerifier?: string;
}

/**
 * Claim a pending post-auth PID ticket (Google-verified credential, no identity
 * yet). The handle becomes the permanent `<handle>@pid` — immutable, never
 * reused or reassigned. The ticket is single-use; expired tickets 410.
 */
export class ClaimDto {
  @Transform(({ value }) => (typeof value === "string" ? value.toLowerCase() : value))
  @Matches(PID_HANDLE_REGEX, { message: "handle must be 3-20 chars: lowercase letters, numbers, underscore" })
  handle!: string;

  /**
   * The claim ticket returned by a cross-origin login (external-wallet verify).
   * Cookie-authenticated callers omit it; a bearer client has no cookie to
   * carry the ticket, so it presents the ticket it already holds.
   */
  @IsOptional()
  @Matches(/^ct_[A-Za-z0-9_-]{20,}$/, { message: "Invalid claim ticket" })
  ticket?: string;

  /**
   * PKCE S256 challenge (H4/ANT-799): the claim UI re-supplies the challenge
   * the login started with, so the minted pid_code binds to the public
   * client's verifier. Required when the ticket's app is a public client.
   */
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{43,128}$/, { message: "Invalid code_challenge" })
  codeChallenge?: string;
}

/**
 * Client-credentials token for an app's backend (no browser). `clientSecret`
 * is required when the app has one set. Optional `scope` narrows the token:
 * only `fiat:transfer` is recognized — scoped tokens are the least-privilege
 * form for escrow releases on `POST /v1/fiat/transfers/*`.
 */
export class AppTokenDto {
  @IsString()
  clientId!: string;

  @IsOptional()
  @IsString()
  clientSecret?: string;

  @IsOptional()
  @IsString()
  @Matches(/^fiat:(transfer|payment)$/, { message: "scope must be fiat:transfer or fiat:payment" })
  scope?: string;
}

/**
 * Rotate an RP backend session (no browser): exchanges its server-held refresh
 * token for a fresh read bearer + rotated refresh token.
 */
export class RpRefreshDto {
  @IsString()
  @MinLength(20, { message: "Invalid refresh token" })
  refreshToken!: string;
}

/**
 * Mint a pid_code for the CURRENT session (cookie-authenticated). Powers consent
 * screens: an already-logged-in user approves an app without re-authenticating.
 */
export class AuthorizeDto {
  @IsString()
  returnTo!: string;

  @IsOptional()
  @IsString()
  clientId?: string;

  /**
   * PKCE S256 challenge (ANT-284): public clients bind the minted pid_code
   * at authorize time; the verifier is presented at exchange. 43-128
   * base64url chars; only S256 is accepted server-side.
   */
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{43,128}$/, { message: "Invalid code_challenge" })
  codeChallenge?: string;
}

/** Wallet account switcher: pick or forget one linked identity. */
export class SwitchAccountDto {
  @Matches(PID_REGEX, { message: "pid must be <handle>@pid" })
  pid!: string;
}

/** Mint an independent session for a first-party client app (its own cookies). */
export class GrantScopeDto {
  @Matches(/^[a-z0-9][a-z0-9_]{0,31}$/, { message: "scope must be 1-32 chars: lowercase letters, numbers, underscore, no leading underscore" })
  scope!: string;

  /** Sign this scope as another identity already signed in this browser
   *  (popup approvals), instead of the caller's own. */
  @IsOptional()
  @Matches(PID_REGEX, { message: "pid must be <handle>@pid" })
  pid?: string;
}