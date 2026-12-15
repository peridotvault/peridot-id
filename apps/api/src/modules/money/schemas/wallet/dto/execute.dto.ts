import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

const SOLANA_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;

class AssertionDto {
  @IsString()
  id!: string;

  /** base64url 64-byte r‖s secp256r1 signature */
  @IsString()
  signature!: string;

  @IsString()
  authenticatorData!: string;

  @IsString()
  clientDataJSON!: string;
}

class ExecuteMetaDto {
  @Matches(SOLANA_PUBKEY_RE, { message: "Meta address is invalid" })
  address!: string;

  @IsBoolean()
  writable!: boolean;

  @IsBoolean()
  signer!: boolean;
}

/**
 * ANT-729 (WS3): first-action authorization for lazy activation (mirrors the
 * withdraw DTO — carries the passkey-signed activation leg, spec WS1 §7.2).
 */
export class FirstActionDto {
  /** Chain-time expiry (unix seconds) the activation passkey signed against. */
  @IsInt()
  @Min(0)
  @Max(4102444800)
  expiry!: number;

  /** Signed fee-policy version for the activation leg. */
  @IsInt()
  @Min(1)
  @Max(65535)
  feePolicyVersion!: number;

  /** The quoted activation estimate the client signed against (drift reference). */
  @Matches(/^\d+$/, { message: "Quoted activation fee must be an integer" })
  quotedActivationLamports!: string;

  /** User-approved upper bound on the activation leg's `networkFee + platformFee`. */
  @Matches(/^\d+$/, { message: "Activation max total fee must be an integer" })
  maxTotalFeeLamports!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => AssertionDto)
  assertion!: AssertionDto;
}

export class SponsoredExecuteDto {
  /** Target program (never the smart-account program — rejected fail-fast). */
  @Matches(SOLANA_PUBKEY_RE, { message: "Target is invalid" })
  target!: string;

  /** Bound CPI accounts, in order (≤ 64; the PDA must be among them as a signer). */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => ExecuteMetaDto)
  metas!: ExecuteMetaDto[];

  /** base64url inner instruction data (≤ 10_240 bytes). */
  @IsString()
  @MaxLength(13_660) // ceil(10240 / 3) * 4
  @Matches(BASE64URL_RE, { message: "Data must be base64url" })
  data!: string;

  /** The chain nonce the passkey signed against. */
  @Matches(/^\d+$/, { message: "Nonce must be an integer" })
  nonce!: string;

  /** Chain-time expiry (unix seconds) the passkey signed against (TTL ≤ 600s enforced). */
  @IsInt()
  @Min(0)
  @Max(4102444800)
  expiry!: number;

  /** The quoted network fee the client signed against (drift reference, not a cap). */
  @Matches(/^\d+$/, { message: "Quoted network fee must be an integer" })
  quotedNetworkFeeLamports!: string;

  /**
   * User-approved upper bound on `networkFee + platformFee` carried by the
   * passkey-signed V4 authorization (spec B5). Required — no silent default
   * (spec edge case 2); submit enforces `totalFee ≤ maxTotalFee` pre-broadcast.
   */
  @Matches(/^\d+$/, { message: "Max total fee must be an integer" })
  maxTotalFeeLamports!: string;

  /** Signed fee-policy version (selects the protocol percentage; unknown versions rejected on-chain). */
  @IsInt()
  @Min(1)
  @Max(65535)
  feePolicyVersion!: number;

  @IsObject()
  @ValidateNested()
  @Type(() => AssertionDto)
  assertion!: AssertionDto;

  /** First-action authorization (required when the account is not yet ACTIVE). */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => FirstActionDto)
  activation?: FirstActionDto;
}

export class ExecuteQuoteDto {
  @Matches(SOLANA_PUBKEY_RE, { message: "Target is invalid" })
  target!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => ExecuteMetaDto)
  metas!: ExecuteMetaDto[];

  /** base64url inner instruction data (length shapes the estimate; content is opaque). */
  @IsString()
  @MaxLength(13_660)
  @Matches(BASE64URL_RE, { message: "Data must be base64url" })
  data!: string;
}

export class ExecuteBatchCallDto {
  @Matches(SOLANA_PUBKEY_RE, { message: "Target is invalid" })
  target!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => ExecuteMetaDto)
  metas!: ExecuteMetaDto[];

  @IsString()
  @MaxLength(13_660)
  @Matches(BASE64URL_RE, { message: "Data must be base64url" })
  data!: string;
}

export class ExecuteBatchQuoteDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => ExecuteBatchCallDto)
  calls!: ExecuteBatchCallDto[];
}

export class SponsoredExecuteBatchDto {
  @IsOptional()
  @IsString()
  quoteId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => ExecuteBatchCallDto)
  calls!: ExecuteBatchCallDto[];

  @Matches(/^\d+$/, { message: "Nonce must be an integer" })
  nonce!: string;

  @IsInt()
  @Min(0)
  @Max(4102444800)
  expiry!: number;

  @Matches(/^\d+$/, { message: "Quoted network fee must be an integer" })
  quotedNetworkFeeLamports!: string;

  @Matches(/^\d+$/, { message: "Max total fee must be an integer" })
  maxTotalFeeLamports!: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  feePolicyVersion!: number;

  @IsObject()
  @ValidateNested()
  @Type(() => AssertionDto)
  assertion!: AssertionDto;
}

export class SwapQuoteDto {
  @Matches(SOLANA_PUBKEY_RE, { message: "Input mint is invalid" })
  inputMint!: string;

  @Matches(SOLANA_PUBKEY_RE, { message: "Output mint is invalid" })
  outputMint!: string;

  @Matches(/^\d{1,24}$/, { message: "Amount must be base units" })
  amount!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  slippageBps?: number;

  /** Linked Solana wallet address when quoting for an external wallet (Phantom). */
  @IsOptional()
  @Matches(SOLANA_PUBKEY_RE, { message: "Owner address is invalid" })
  owner?: string;
}
