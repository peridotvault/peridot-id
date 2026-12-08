import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsString, Matches, Max, Min } from "class-validator";

export class MarketQuotesQuery {
  @Transform(({ value }) => typeof value === "string" ? [...new Set(value.split(","))] : value)
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30)
  @IsString({ each: true }) @Matches(/^(coin:(sol|usdc|eth|bnb|mon)|solana:[1-9A-HJ-NP-Za-km-z]{32,44})$/, { each: true })
  assets!: string[];
}
export class MarketHistoryQuery {
  @IsIn(["coin:sol", "coin:usdc", "coin:eth", "coin:bnb", "coin:mon"])
  asset!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(365)
  days = 1;
}
export interface MarketQuote {
  asset: string; priceUsd: number; priceIdr?: number;
  name?: string; symbol?: string; image?: string; address?: string;
  marketCapUsd?: number; fdvUsd?: number; volumeUsd24h?: number;
  source: string; observedAt: number; stale: boolean;
}
export interface MarketHistory {
  asset: string; prices: [number, number][]; source: string;
  observedAt: number; stale: boolean; resolution: number;
}
