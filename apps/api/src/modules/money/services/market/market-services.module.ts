import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { BlockscoutTokens } from "../../../../integrations/chain/blockscout-provider";
import { OnchainTokens } from "../../../../integrations/chain/onchain-tokens-provider";
import { OnchainTransfers, TRANSFER_PROVIDER } from "../../../../integrations/chain/onchain-transfers-provider";
import { NFT_PROVIDER, TOKEN_PROVIDER } from "../../../../integrations/chain/token-provider";
import { CoinGeckoProvider } from "../../../../integrations/market/coingecko-provider";
import { JupiterTokenProvider } from "../../../../integrations/market/jupiter-token-provider";
import { MARKET_PROVIDER } from "../../../../integrations/market/market-provider";
import { MarketRepository } from "../../repositories/market/market.repository";
import { MarketService } from "./market.service";
@Module({
  providers: [
    MarketRepository,
    MarketService,
    JupiterTokenProvider,
    { provide: MARKET_PROVIDER, useClass: CoinGeckoProvider },
    // Wallet trades and transfers come only from the onchain index
    // (chains 1/56/8453/42161). No Pro key means the feed is off, not that
    // another provider silently answers.
    {
      provide: TRANSFER_PROVIDER,
      useFactory: (config: ConfigService) => {
        const key = config.get<string>("COINGECKO_PRO_API_KEY");
        return key ? new OnchainTransfers(key) : { chains: [], transfers: async () => ({ rows: [], complete: true }) };
      },
      inject: [ConfigService],
    },
    // ERC-20 holdings: CoinGecko prices them, the chain index only lists them.
    // Without a Pro key the index answers (amount only, no USD value).
    {
      provide: TOKEN_PROVIDER,
      useFactory: (config: ConfigService) => {
        const key = config.get<string>("COINGECKO_PRO_API_KEY");
        return key ? new OnchainTokens(key) : new BlockscoutTokens(config.get<string>("BLOCKSCOUT_API_KEY"));
      },
      inject: [ConfigService],
    },
    // NFTs are not in the CoinGecko onchain balances endpoint; the chain index
    // (Blockscout) lists ERC-721 / ERC-1155 for the same indexed chains.
    {
      provide: NFT_PROVIDER,
      useFactory: (config: ConfigService) => new BlockscoutTokens(config.get<string>("BLOCKSCOUT_API_KEY")),
      inject: [ConfigService],
    },
  ],
  exports: [MarketService],
})
export class MarketServicesModule {}
