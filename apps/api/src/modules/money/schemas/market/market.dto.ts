import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Matches, Max, Min } from "class-validator";
import { TRADE_NETWORKS } from "../../../../integrations/market/coingecko-provider";
import { ONCHAIN_WALLET_CHAINS } from "../../../../integrations/chain/onchain-tokens-provider";
import { NFT_CHAINS, TOKEN_CHAINS } from "../../../../integrations/chain/token-provider";

export class MarketQuotesQuery {
  @Transform(({ value }) => typeof value === "string" ? [...new Set(value.split(","))] : value)
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30)
  @IsString({ each: true }) @Matches(/^(coin:(sol|usdc|eth|bnb|mon)|solana:[1-9A-HJ-NP-Za-km-z]{32,44})$/, { each: true })
  assets!: string[];
}
export interface MarketWalletTrade {
  id: string;
  /** Registry chain reference the trade settled on ("8453"). */
  chain: string;
  txHash: string;
  /** ISO timestamp. */
  at: string;
  kind: "buy" | "sell";
  /** Token contracts, lowercase; the wrapped-native address stands in for the gas coin. */
  fromToken: string;
  /** Decimal units as reported upstream (not base units). */
  fromAmount: string;
  toToken: string;
  toAmount: string;
  valueUsd: number | null;
  /** Pool's DEX identifier ("uniswap_v3", "pancakeswap"); null when the provider gave none. */
  dex: string | null;
}
export class MarketWalletParams {
  /** EVM address only: the upstream path is built from it, so it is never free-form. */
  @Matches(/^0x[0-9a-fA-F]{40}$/)
  address!: string;
}
export class MarketWalletTradesQuery {
  @IsIn(Object.keys(TRADE_NETWORKS))
  chain!: string;
  /** Oldest row the caller already holds (ms epoch); omit for the newest page. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  before?: number;
}
export interface MarketWalletTradePage {
  trades: MarketWalletTrade[];
  /** False = the address has older trades still unread. */
  complete: boolean;
}
export class MarketWalletTransfersQuery {
  @IsIn(ONCHAIN_WALLET_CHAINS)
  chain!: string;
  /** Oldest row the caller already holds (ms epoch); omit for the newest page. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  before?: number;
}
export interface MarketWalletTransferPage {
  transfers: MarketWalletTransfer[];
  /** False = the address has older rows still unread. */
  complete: boolean;
}
export interface MarketWalletTransfer {
  id: string;
  /** Registry chain reference ("8453"). */
  chain: string;
  txHash: string;
  /** ISO timestamp. */
  at: string;
  direction: "in" | "out";
  /** ERC-20 / SPL contract, lowercase. The gas coin is not a token movement. */
  token: string;
  /** Token symbol from the index; undecoded rows are never listed. */
  symbol: string;
  /** Base units. */
  amount: string;
  decimals: number;
  counterparty: string;
}
export class MarketWalletTokensQuery {
  @IsIn(TOKEN_CHAINS)
  chain!: string;
}
export class MarketWalletNftsQuery {
  @IsIn(NFT_CHAINS)
  chain!: string;
}
/** One ERC-721 / ERC-1155 collectible held by an EVM wallet. */
export interface MarketWalletNft {
  /** Registry chain reference ("1", "8453", "42161"). */
  chain: string;
  /** Contract, lowercase. */
  contract: string;
  tokenId: string;
  name: string | null;
  image: string | null;
  collection: string | null;
  symbol: string | null;
  type: "ERC-721" | "ERC-1155";
}
/** One ERC-20 holding: a token the wallet can list and show transfers for. */
export interface MarketWalletToken {
  /** ERC-20 contract, lowercase. */
  token: string;
  symbol: string | null;
  name: string | null;
  decimals: number;
  /** Base units. */
  amount: string;
  /** USD per whole token; null when no index prices it. */
  priceUsd: number | null;
  /** Logo URL from the index; null when the token has no indexed image. */
  image: string | null;
  /** Pool liquidity (USD); null when the index reports none. */
  liquidityUsd: number | null;
  /** 24h traded volume (USD); null when the index reports none. */
  volumeUsd24h: number | null;
  /** Market cap (USD); null when the index reports none. */
  marketCapUsd: number | null;
  /** The index maps this contract to a CoinGecko coin (legitimacy signal). */
  verified: boolean;
  /** True when the source indexes markets, so missing data means "no market". */
  marketIndexed: boolean;
}
export class MarketHistoryQuery {
  /**
   * A CoinGecko coin id, or the onchain asset that charts a held token:
   * `solana:<mint>` (SPL) or `eip155:<chain>:<contract>` (ERC-20).
   */
  @Matches(/^(coin:(sol|usdc|eth|bnb|mon)|solana:[1-9A-HJ-NP-Za-km-z]{32,44}|eip155:(1|56|8453|42161):0x[0-9a-fA-F]{40}|[a-z0-9][a-z0-9._-]{0,119})$/)
  asset!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(365)
  days = 1;
}
export interface MarketQuote {
  asset: string; /** Null = metadata-only row for a held token without a price. */
  priceUsd: number | null; priceIdr?: number;
  name?: string; symbol?: string; image?: string; address?: string;
  marketCapUsd?: number; fdvUsd?: number; volumeUsd24h?: number;
  liquidityUsd?: number; marketIndexed?: boolean; verified?: boolean;
  source: string; observedAt: number; stale: boolean;
}
export interface MarketHistory {
  asset: string; prices: [number, number][]; source: string;
  observedAt: number; stale: boolean; resolution: number;
}


export class ExploreQuery {
  @IsOptional() @IsIn(['all', 'stocks', 'etfs', 'xstocks'])
  scope: 'all' | 'stocks' | 'etfs' | 'xstocks' = 'all';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000)
  page = 1;
  @IsOptional() @IsIn(['market_cap_desc', 'volume_desc', 'trending', 'losers'])
  order: 'market_cap_desc' | 'volume_desc' | 'trending' | 'losers' = 'market_cap_desc';
  @IsOptional() @IsString() @Matches(/^[^\x00-\x1f]{0,64}(?![\s\S])/)
  q = '';
}
export class ExploreAssetParams {
  @Matches(/^[a-z0-9][a-z0-9._-]{0,119}$/)
  id!: string;
}

export class RwaListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10)
  page = 1;
}
export class RwaParams {
  @Matches(/^[a-z0-9][a-z0-9._-]{0,119}$/)
  id!: string;
}
export class SolanaMintParams {
  @Matches(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
  mint!: string;
}
