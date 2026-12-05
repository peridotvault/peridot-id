// Admin chain-registry DTOs. Secrets never appear in RESPONSES — the EVM
// relayer key (EvmRelayerKey, dashboard-managed since ANT-193) is write-only
// via the admin API and read server-side only. Other relayer keys and RPC API
// keys stay in env by design.
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { MAX_PROTOCOL_FEE_BPS } from "../../../../shared/solana-relay";

export class CreateChainDto {
  @IsIn(["solana", "eip155"])
  namespace!: string;

  @IsString()
  @MaxLength(88)
  reference!: string;

  @IsString()
  @MaxLength(64)
  name!: string;

  @IsString()
  @MaxLength(12)
  nativeSymbol!: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  decimals?: number;

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(5)
  @IsOptional()
  rpcUrls?: string[];

  @IsString()
  @MaxLength(256)
  @IsOptional()
  explorerUrl?: string;

  @IsString()
  @MaxLength(512)
  @IsOptional()
  logoUrl?: string;

  @IsBoolean()
  @IsOptional()
  isTestnet?: boolean;
}

export class UpdateChainDto {
  @IsString()
  @MaxLength(64)
  @IsOptional()
  name?: string;

  @IsString()
  @MaxLength(12)
  @IsOptional()
  nativeSymbol?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  decimals?: number;

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(5)
  @IsOptional()
  rpcUrls?: string[];

  @IsString()
  @MaxLength(256)
  @IsOptional()
  explorerUrl?: string;

  @IsString()
  @MaxLength(512)
  @IsOptional()
  logoUrl?: string;

  @IsBoolean()
  @IsOptional()
  isTestnet?: boolean;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

export class VerifyAppDto {
  @IsBoolean()
  verified!: boolean;
}

/**
 * ANT-804 §6.3: admin verification grant/revoke per clientId (deny-by-default,
 * recorded justification, optional expiry). Auth: admin role + audit.
 */
export class VerificationDto {
  @IsBoolean()
  isVerified!: boolean;

  @IsString()
  @MinLength(5, { message: "justification is required (min 5 chars)" })
  @MaxLength(2000)
  justification!: string;

  /** Grant expiry (ISO datetime, must be future). Omitted = no expiry. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  expiresAt?: string;
}

/** Write-only EVM auto-deploy relayer key (0x-prefixed 32-byte hex). Never returned by any endpoint. */
export class SetEvmRelayerDto {
  @IsString()
  @Matches(/^0x[0-9a-fA-F]{64}$/, { message: "relayer secret must be 0x-prefixed 32-byte hex" })
  secret!: string;
}

export class UpsertContractDto {
  // ANT-763: v2 rows (factory_v2, account_implementation_v2) register the
  // batch deployment family alongside the frozen v1 rows (dual-factory reads).
  @IsIn(["factory", "account_implementation", "factory_v2", "account_implementation_v2", "verifier", "paymaster", "program"])
  type!: string;

  @IsString()
  @Matches(/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, {
    message: "contract address must be an EVM 0x address or a base58 Solana address",
  })
  address!: string;

  @IsString()
  @MaxLength(32)
  @IsOptional()
  versionLabel?: string;

  @IsString()
  @MaxLength(88)
  @IsOptional()
  deployTxHash?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

export class CreateTokenDeploymentDto {
  /** chains.id — the dashboard picks from the chains table. */
  @IsUUID()
  chainId!: string;

  @IsString()
  @Matches(/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, {
    message: "mint must be an EVM 0x address or a base58 Solana mint",
  })
  mint!: string;

  @IsInt()
  @Min(0)
  decimals!: number;

  @IsBoolean()
  @IsOptional()
  isVisible?: boolean;

  @IsBoolean()
  @IsOptional()
  isPinned?: boolean;

  @IsInt()
  @Min(0)
  @IsOptional()
  sortOrder?: number;
}

export class CreateTokenDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,24}$/, { message: "symbol must be 1-24 letters/digits/_/-" })
  symbol!: string;

  @IsString()
  @MaxLength(64)
  name!: string;

  @IsString()
  @Matches(/^https:\/\/coin-images\.coingecko\.com\//, {
    message: "logoSourceUrl must be a CoinGecko image URL from the preview step",
  })
  @MaxLength(512)
  @IsOptional()
  logoSourceUrl?: string;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateTokenDeploymentDto)
  @IsOptional()
  deployments?: CreateTokenDeploymentDto[];
}

export class UpdateTokenDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,24}$/, { message: "symbol must be 1-24 letters/digits/_/-" })
  @IsOptional()
  symbol?: string;

  @IsString()
  @MaxLength(64)
  @IsOptional()
  name?: string;
}

export class UpdateTokenDeploymentDto {
  @IsInt()
  @Min(0)
  @IsOptional()
  decimals?: number;

  @IsBoolean()
  @IsOptional()
  isVisible?: boolean;

  @IsBoolean()
  @IsOptional()
  isPinned?: boolean;

  @IsInt()
  @Min(0)
  @IsOptional()
  sortOrder?: number;
}

export class PreviewTokenDto {
  @IsIn(["solana", "eip155"])
  chainNamespace!: string;

  @IsString()
  @MaxLength(88)
  chainReference!: string;

  @IsString()
  @Matches(/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, {
    message: "mint must be an EVM 0x address or a base58 Solana mint",
  })
  mint!: string;
}

export class PreviewChainDto {
  @IsIn(["solana", "eip155"])
  chainNamespace!: string;

  @IsString()
  @MaxLength(88)
  reference!: string;

  @IsString()
  @MaxLength(256)
  rpcUrl!: string;
}

/** F3: manual circuit-breaker resume. Evidence is required and recorded in the security log. */
export class CloseBreakerDto {
  @IsString()
  @MaxLength(88)
  chain!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  evidence!: string;
}

export class OpenRelayerBreakerDto {
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class CloseRelayerBreakerDto {
  @IsString()
  @MaxLength(2000)
  evidence!: string;
}

/**
 * One per-chain MIN_FEE leg of a fee-policy version (base units, decimal string).
 * @deprecated ANT-743: minima removed — `CreateFeePolicyDto.minima` is accepted
 * but ignored (never persisted, never read). Kept for contract compatibility.
 */
export class FeePolicyMinDto {
  @IsIn(["solana", "eip155"])
  namespace!: string;

  @IsString()
  @MaxLength(128)
  reference!: string;

  @Matches(/^\d+$/, { message: "minFee must be a non-negative integer (base units)" })
  minFee!: string;
}

/**
 * Publish a new chain fee-policy version (ANT-730, spec §4.3). New versions
 * only — published rows are never mutated. The row starts inactive; activate
 * it via `POST /v1/admin/fee-policies/:version/activate`.
 *
 * ANT-743: `minima` is accepted for contract compatibility but IGNORED
 * (never persisted, never read — quotes are pure percentage). No floor gate.
 */
export class CreateFeePolicyDto {
  @IsInt()
  @Min(0)
  @Max(MAX_PROTOCOL_FEE_BPS)
  bps!: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => FeePolicyMinDto)
  minima?: FeePolicyMinDto[];

  @IsString()
  @MaxLength(64)
  @IsOptional()
  fxSource?: string;

  @IsString()
  @MaxLength(32)
  @IsOptional()
  fxAsOf?: string;
}
