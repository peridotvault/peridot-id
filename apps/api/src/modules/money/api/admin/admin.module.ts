import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { ChainModule } from "../../../../integrations/chain/chain.module";
import { FeeModule } from "../fee/fee.module";
import { WasabiStorageService } from "../../../../shared/wasabi-storage";
import { RelayerModule } from "../relayer/relayer.module";
import { AdminController } from "./admin.controller";
import { AdminService } from "../../services/admin/admin.service";
import { ChainPreviewService } from "../../services/admin/chain-preview.service";
import { TokenPreviewService } from "../../services/admin/token-preview.service";

@Module({
  imports: [SharedModule, ChainModule, FeeModule, RelayerModule],
  controllers: [AdminController],
  providers: [AdminService, ChainPreviewService, TokenPreviewService, WasabiStorageService],
})
export class AdminModule {}
