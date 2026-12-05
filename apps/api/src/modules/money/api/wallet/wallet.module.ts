import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { ChainModule } from "../../../../integrations/chain/chain.module";
import { FeeModule } from "../fee/fee.module";
import { RelayerModule } from "../relayer/relayer.module";
import { WalletController } from "./wallet.controller";
import { RotateService } from "../../services/wallet/rotate.service";
import { SponsoredWithdrawService } from "../../services/wallet/sponsored-withdraw.service";
import { WalletService } from "../../services/wallet/wallet.service";

@Module({
  imports: [SharedModule, ChainModule, FeeModule, RelayerModule],
  controllers: [WalletController],
  providers: [WalletService, SponsoredWithdrawService, RotateService],
})
export class WalletModule {}
