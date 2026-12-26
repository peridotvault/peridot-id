/** One ERC-20 holding: the token's identity, raw balance, and USD price if known. */
export interface ProviderToken {
  /** Contract, lowercase. */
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
/** Chains the wallet may ask token balances for (any provider in this folder). */
export const TOKEN_CHAINS = ["1", "56", "8453", "42161"] as const;
export const TOKEN_PROVIDER = Symbol("TOKEN_PROVIDER");
export interface TokenProvider {
  /** ERC-20 balances of the address on one chain. */
  tokens(address: string, chain: string): Promise<ProviderToken[]>;
  /** Chains this provider can answer for; anything else must not be requested. */
  readonly chains: readonly string[];
}

/** Chains whose index lists ERC-721 / ERC-1155 collectibles. */
export const NFT_CHAINS = ["1", "8453", "42161"] as const;
export const NFT_PROVIDER = Symbol("NFT_PROVIDER");
export interface ProviderNft {
  /** Contract, lowercase. */
  contract: string;
  tokenId: string;
  /** Instance name when indexed, else collection name. */
  name: string | null;
  image: string | null;
  collection: string | null;
  symbol: string | null;
  type: "ERC-721" | "ERC-1155";
}
export interface NftProvider {
  /** ERC-721 / ERC-1155 collectibles held by the address on one chain. */
  nfts(address: string, chain: string): Promise<ProviderNft[]>;
  /** Chains this provider can answer for. */
  readonly chains: readonly string[];
}
