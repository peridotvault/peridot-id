import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from "class-validator";
import type { WalletNamespace } from "../wallet-namespace";

/**
 * Ask for a challenge to prove control of an external wallet address.
 * `action` defaults to `login`; `link` additionally requires a session.
 */
export class WalletChallengeDto {
  /**
   * Wallet provider code. Any code matching the catalogue format is accepted:
   * catalogue rows are validated as before, unknown wallets authenticate on
   * the chain proof alone (the code is attribution, never authority).
   */
  @IsOptional()
  @Matches(/^[a-z][a-z0-9_]{1,31}$/, { message: "Invalid provider code" })
  providerCode?: string;

  /** Wallet-reported display name for the linked-wallet list. */
  @IsOptional()
  @IsString()
  @Length(1, 80)
  @Matches(/^[^\u0000-\u001F\u007F]+$/, { message: "Invalid provider name" })
  providerName?: string;

  @IsIn(["solana", "evm"])
  namespace!: WalletNamespace;

  /** Chain reference the proof is bound to ("mainnet-beta", "1", …). */
  @IsString()
  @Length(1, 32)
  reference!: string;

  @IsString()
  @Length(20, 100)
  address!: string;

  @IsOptional()
  @IsIn(["login", "link"])
  action?: "login" | "link";

  /** Cross-origin success origin (allowlisted / registered to `clientId`). */
  @IsOptional()
  @IsString()
  returnTo?: string;

  /** Registered third-party app this login is for (binds the pid_code to it). */
  @IsOptional()
  @IsString()
  clientId?: string;

  /** PKCE S256 challenge — required for public clients (same rule as Google/passkey). */
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{43,128}$/, { message: "Invalid code_challenge" })
  codeChallenge?: string;
}

/**
 * Present the wallet's signature over the issued message. Encoding is per
 * chain: base64 (Solana) or hex (EVM).
 */
export class WalletVerifyDto {
  @IsUUID()
  challengeId!: string;

  @IsString()
  @Length(32, 200)
  signature!: string;
}


/** Callback query Phantom appended to the relay redirect (posted by /wallet-callback). */
export class WalletDeeplinkCallbackDto {
  @IsOptional() @IsString() @MaxLength(8192) data?: string;
  @IsOptional() @IsString() @MaxLength(256) nonce?: string;
  @IsOptional() @IsString() @MaxLength(256) phantom_encryption_public_key?: string;
  @IsOptional() @IsString() @MaxLength(128) errorCode?: string;
  @IsOptional() @IsString() @MaxLength(512) errorMessage?: string;
}

/** Link a proven wallet; `move` explicitly allows taking it from another PID. */
export class WalletLinkDto extends WalletVerifyDto {
  @IsOptional() @IsBoolean() move?: boolean;
}
