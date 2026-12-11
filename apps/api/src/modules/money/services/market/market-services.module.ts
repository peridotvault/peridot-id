import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { BlockscoutTransfers, TRANSFER_PROVIDER } from "../../../../integrations/chain/blockscout-provider";
import { OnchainTokens } from "../../../../integrations/chain/onchain-tokens-provider";
import { OnchainTransfers } from "../../../../integrations/chain/onchain-transfers-provider";
import { TOKEN_PROVIDER } from "../../../../integrations/chain/token-provider";
import { WalletTransfers } from "../../../../integrations/chain/wallet-transfers";
import { CoinGeckoProvider } from "../../../../integrations/market/coingecko-provider";
import { MARKET_PROVIDER } from "../../../../integrations/market/market-provider";
import { MarketRepository } from "../../repositories/market/market.repository";
import { MarketService } from "./market.service";
@Module({
  providers: [
    MarketRepository,
    MarketService,
    { provide: MARKET_PROVIDER, useClass: CoinGeckoProvider },
    // Token transfers come from the onchain index (covers BSC too); the chain
    // index adds the gas coin and answers alone when there is no Pro key. The
    // Blockscout key only switches its half to the unified host.
    {
      provide: TRANSFER_PROVIDER,
      useFactory: (config: ConfigService) => {
        const index = new BlockscoutTransfers(config.get<string>("BLOCKSCOUT_API_KEY"));
        const key = config.get<string>("COINGECKO_PRO_API_KEY");
        return key ? new WalletTransfers(new OnchainTransfers(key), index) : index;
      },
      inject: [ConfigService],
    },
    // ERC-20 holdings: CoinGecko prices them, the chain index only lists them.
    // Without a Pro key the index answers (amount only, no USD value).
    {
      provide: TOKEN_PROVIDER,
      useFactory: (config: ConfigService) => {
        const key = config.get<string>("COINGECKO_PRO_API_KEY");
        return key ? new OnchainTokens(key) : new BlockscoutTransfers(config.get<string>("BLOCKSCOUT_API_KEY"));
      },
      inject: [ConfigService],
    },
  ],
  exports: [MarketService],
})
export class MarketServicesModule {}
