import { Type } from "class-transformer";
import { IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { EvmActivateAssertionDto } from "./evm-activate.dto";

/**
 * Post-activation EVM smart-account owner execute (V4). Used by the wallet's
 * agent-payment funding flow: the server re-validates the exact bound transfer
 * plan (chain, asset, amount, deposit address) when `agentPaymentIntentId` is
 * supplied and never accepts agent-supplied calldata.
 */
export class EvmExecuteQuoteDto {
  @Matches(/^0x[0-9a-fA-F]{40}$/, { message: "to must be a 0x EVM address" })
  to!: string;

  @Matches(/^\d+$/, { message: "value must be wei (positive integer)" })
  value!: string;

  @Matches(/^0x[0-9a-fA-F]*$/, { message: "data must be 0x hex" })
  data!: string;

  @IsOptional()
  @IsUUID()
  agentPaymentIntentId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  agentPaymentVersion?: number;

  /** Pre-signature dispatch claim binding (H2.3). */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,64}$/, { message: "agentPaymentClaimId is invalid" })
  agentPaymentClaimId?: string;
}

export class EvmExecuteDto {
  @Matches(/^0x[0-9a-fA-F]{40}$/, { message: "to must be a 0x EVM address" })
  to!: string;

  @Matches(/^\d+$/, { message: "value must be wei (positive integer)" })
  value!: string;

  @Matches(/^0x[0-9a-fA-F]*$/, { message: "data must be 0x hex" })
  data!: string;

  /** Execute authorization deadline (unix seconds, TTL ≤ 600s). */
  @IsInt()
  @Min(0)
  deadline!: number;

  /** Signed fee-policy version for the execute leg (2 = V4 only). */
  @IsInt()
  @Min(2)
  @Max(2)
  feePolicyVersion!: number;

  /** User-approved bound on the execute-leg total (REQUIRED). */
  @Matches(/^\d+$/, { message: "maxTotalFeeWei must be wei (positive integer)" })
  maxTotalFeeWei!: string;

  /** The quoted execute-leg network fee the assertion was signed against. */
  @Matches(/^\d+$/, { message: "Quoted network fee must be wei (positive integer)" })
  quotedNetworkFeeWei!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => EvmActivateAssertionDto)
  assertion!: EvmActivateAssertionDto;

  /** Bound agent-payment intent (strict plan validation on the server). */
  @IsOptional()
  @IsUUID()
  agentPaymentIntentId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  agentPaymentVersion?: number;

  /** Pre-signature dispatch claim binding (claimed via POST /v1/agent/payments/:id/dispatch). */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,64}$/, { message: "agentPaymentClaimId is invalid" })
  agentPaymentClaimId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  firstActionId?: string;
}
