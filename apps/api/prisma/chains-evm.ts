// Top 20 EVM mainnets, snapshot 2026-12-04.
// Ranked by DefiLlama TVL; name/logo come from CoinGecko `/asset_platforms`
// matched on chain id. Seed rows start INACTIVE with no RPC: activate one in the
// dashboard after adding its RPC URL (and contracts, if it should sign).
// The logoUrl here is the CoinGecko source, not what runs: `db:mirror-logos`
// copies each image into Wasabi and rewrites the row to our logo proxy.
// shortcut: static snapshot, regenerate when the list goes stale.
export const EVM_MAINNET_CHAINS: Array<{
  chainId: string;
  name: string;
  nativeSymbol: string;
  logoUrl: string | null;
}> = [
  { chainId: "1", name: "Ethereum", nativeSymbol: "ETH", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/279/large/ethereum.png?1706606803" },
  { chainId: "8453", name: "Base", nativeSymbol: "ETH", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/131/large/base.png?1759905869" },
  { chainId: "56", name: "BNB Smart Chain", nativeSymbol: "BNB", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/1/large/bnb_smart_chain.png?1706606721" },
  { chainId: "42161", name: "Arbitrum One", nativeSymbol: "ARB", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/33/large/AO_logomark.png?1706606717" },
  { chainId: "4663", name: "Robinhood", nativeSymbol: "ETH", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/102132299/large/robinhood.png?1782921203" },
  { chainId: "143", name: "Monad", nativeSymbol: "MON", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/22182/large/monad.png?1729046263" },
  { chainId: "57073", name: "Ink", nativeSymbol: "ETH", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/22194/large/ink.jpg?1737600222" },
  { chainId: "137", name: "Polygon POS", nativeSymbol: "MATIC", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/15/large/polygon_pos.png?1706606645" },
  { chainId: "5042", name: "Arc", nativeSymbol: "USDC", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/102132310/large/arc.jpg?1787556380" },
  { chainId: "9745", name: "Plasma", nativeSymbol: "XPL", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/32256/large/plasma.jpg?1758000963" },
  { chainId: "43114", name: "Avalanche", nativeSymbol: "AVAX", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/12/large/avalanche.png?1706606775" },
  { chainId: "10", name: "Optimism", nativeSymbol: "OP", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/41/large/optimism.png?1706606778" },
  { chainId: "988", name: "Stable", nativeSymbol: "STABLE", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/32271/large/stable.png?1765196531" },
  { chainId: "1672", name: "Pharos", nativeSymbol: "PROS", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/102132307/large/pharos.png?1784175023" },
  { chainId: "4217", name: "Tempo", nativeSymbol: "ETH", logoUrl: null },
  { chainId: "100", name: "Gnosis Chain", nativeSymbol: "GNO", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/11062/large/Aatar_green_white.png?1706606458" },
  { chainId: "5000", name: "Mantle", nativeSymbol: "MNT", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/140/large/mantle.jpeg?1706606701" },
  { chainId: "25", name: "Cronos", nativeSymbol: "CRO", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/46/large/cronos.jpeg?1706606792" },
  { chainId: "30", name: "Rootstock RSK", nativeSymbol: "RIF", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/5070/large/Rootstock_RSK.jpg?1724842928" },
  { chainId: "677", name: "BOT Chain", nativeSymbol: "BOT", logoUrl: "https://coin-images.coingecko.com/asset_platforms/images/102132302/large/botchain.jpg?1782095255" },
];
