import { Module } from "@nestjs/common";
import { WasabiStorageService } from "../../shared/wasabi-storage";
import { ChainController } from "./chain.controller";
import { ChainRegistryService } from "./chain-registry.service";
import { TokenController } from "./token.controller";
import { AssetClassificationController } from "./asset-classification.controller";
import { AssetClassificationService } from "./asset-classification.service";
import { TokenRegistryService } from "./token-registry.service";

@Module({
  controllers: [ChainController, TokenController, AssetClassificationController],
  providers: [ChainRegistryService, TokenRegistryService, WasabiStorageService, AssetClassificationService],
  exports: [ChainRegistryService, TokenRegistryService],
})
export class ChainModule {}
