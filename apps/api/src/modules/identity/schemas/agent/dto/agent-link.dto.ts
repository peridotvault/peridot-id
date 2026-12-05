import { IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";

export class AgentLinkStartDto {
  /** Owner-reported Agent ID, e.g. `ifal.ai`. Display text only: nothing resolves it. */
  @IsString()
  @MaxLength(64)
  reportedName!: string;

  /** Agentic Wallet holder address. Holder status is read on chain, never trusted. */
  @Matches(/^0x[0-9a-fA-F]{40}$/, { message: "holderAddress must be a 0x-prefixed EVM address" })
  holderAddress!: string;
}

export class AgentLinkFinishDto {
  @IsUUID()
  challengeId!: string;

  /**
   * 64 bytes (no `0x`, Binance Developer Mode) or 65 bytes (browser wallet).
   * `signatureRecovery` is required only for the 64-byte form.
   */
  @Matches(/^(0x)?[0-9a-fA-F]{128}([0-9a-fA-F]{2})?$/, {
    message: "signature must be 64 or 65 bytes of hex, 0x-prefixed or not",
  })
  signature!: string;

  /** Recovery id from Binance `sign-message execute` (`signatureRecovery`). */
  @IsOptional()
  @Matches(/^(0x)?[0-9a-fA-F]{2}$/, { message: "signatureRecovery must be one byte" })
  signatureRecovery?: string;

  /** Hash of the holder's `PeridotAgentRegistry.link` transaction, when already sent. */
  @IsOptional()
  @Matches(/^0x[0-9a-fA-F]{64}$/, { message: "registryTxHash must be a 32-byte hash" })
  registryTxHash?: string;
}

export class AgentRegistryCheckDto {
  @IsOptional()
  @Matches(/^0x[0-9a-fA-F]{64}$/, { message: "registryTxHash must be a 32-byte hash" })
  registryTxHash?: string;
}
