import { IsInt, IsOptional, Matches, Max, Min } from "class-validator";

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export class EvmSwapQuoteDto {
  /** Registry chain reference of the EVM chain ("56" = BSC). */
  @Matches(/^\d{1,10}$/, { message: "Chain reference is invalid" })
  chainReference!: string;

  /** ERC-20 contract or the native sentinel 0xEeee…EEeE. */
  @Matches(EVM_ADDRESS, { message: "Input token is invalid" })
  tokenIn!: string;

  @Matches(EVM_ADDRESS, { message: "Output token is invalid" })
  tokenOut!: string;

  /** Input amount in base units. */
  @Matches(/^\d{1,78}$/, { message: "Amount must be base units" })
  amountIn!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  slippageBps?: number;

  /** Linked external EVM wallet address that will sign the swap. */
  @Matches(EVM_ADDRESS, { message: "Owner address is invalid" })
  owner!: string;
}
