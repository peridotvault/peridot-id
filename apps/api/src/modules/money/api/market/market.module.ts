import { Module } from "@nestjs/common";
import { MarketServicesModule } from "../../services/market/market-services.module";
import { MarketController } from "./market.controller";
@Module({ imports: [MarketServicesModule], controllers: [MarketController] })
export class MarketModule {}
