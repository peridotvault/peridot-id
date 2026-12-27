import { Module } from "@nestjs/common";
import { ChainModule } from "../../../../integrations/chain/chain.module";
import { SharedModule } from "../../../../shared/shared.module";
import { FiatModule } from "../fiat/fiat.module";
import { MarketServicesModule } from "../../services/market/market-services.module";
import { WalletModule } from "../wallet/wallet.module";
import { WalletPortfolioService } from "../../services/wallet/portfolio.service";

// Service-layer DI module for the read-only portfolio seam (money domain).
@Module({
  imports: [SharedModule, ChainModule, WalletModule, MarketServicesModule, FiatModule],
  providers: [WalletPortfolioService],
  exports: [WalletPortfolioService],
})
export class PortfolioProvidersModule {}
