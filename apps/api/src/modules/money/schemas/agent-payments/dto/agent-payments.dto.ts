import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from "class-validator";

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const SIGNED_OPERATION_REF_RE = /^[A-Za-z0-9._:/+-]{8,256}$/;
const CHAIN_TX_HASH_RE = /^[A-Za-z0-9:_-]{8,128}$/;

export class ListAgentPaymentsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(UUID_RE, { message: "cursor is invalid" })
  cursor?: string;
}

export class ApproveAgentPaymentDto {
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @Matches(DIGEST_RE, { message: "expectedDigest is invalid" })
  expectedDigest!: string;
}

export class DispatchAgentPaymentDto {
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @Matches(DIGEST_RE, { message: "expectedDigest is invalid" })
  expectedDigest!: string;
}

export class CheckAgentPaymentDispatchDto {
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,64}$/, { message: "claimId is invalid" })
  claimId!: string;
}

export class AdmitAgentPaymentDispatchDto {
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,64}$/, { message: "claimId is invalid" })
  claimId!: string;

  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @Matches(/^[A-Za-z0-9._:/+=-]{8,512}$/, { message: "operation is invalid" })
  operation!: string;
}

export class AbandonAgentPaymentDispatchDto {
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,64}$/, { message: "claimId is invalid" })
  claimId!: string;

  @IsInt()
  @Min(1)
  expectedVersion!: number;

  /** Only a proven pre-signature rejection; unknown outcomes stay reconciling. */
  @IsIn(["signer_rejected"], { message: "reason is invalid" })
  reason!: "signer_rejected";
}

export class RejectAgentPaymentDto {
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class SubmitAgentPaymentDto {
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsString()
  @Matches(SIGNED_OPERATION_REF_RE, { message: "signedOperationRef is invalid" })
  signedOperationRef!: string;

  @IsString()
  @Matches(CHAIN_TX_HASH_RE, { message: "chainTxHash is invalid" })
  chainTxHash!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,64}$/, { message: "claimId is invalid" })
  claimId?: string;
}
