import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsUUID } from "class-validator";

export class OAuthConsentDto {
  /** Pending request from `/oauth/authorize`. Consumed by this call, once. */
  @IsUUID()
  requestId!: string;

  @IsIn(["approve", "deny"])
  decision!: "approve" | "deny";

  /** EVM ChainAccount ids the client may use as a payment source (approve only). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID("4", { each: true })
  accountIds?: string[];
}
