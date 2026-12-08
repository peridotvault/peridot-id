import { Module } from "@nestjs/common";
import { CoinGeckoProvider } from "../../../../integrations/market/coingecko-provider";
import { MARKET_PROVIDER } from "../../../../integrations/market/market-provider";
import { MarketRepository } from "../../repositories/market/market.repository";
import { MarketService } from "./market.service";
@Module({ providers: [MarketRepository, MarketService, { provide: MARKET_PROVIDER, useClass: CoinGeckoProvider }], exports: [MarketService] })
export class MarketServicesModule {}
