import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { ChainModule } from "../../../../integrations/chain/chain.module";
import { FeeModule } from "../fee/fee.module";
import { AccountController } from "./account.controller";
import { AccountService } from "../../services/account/account.service";
import { ActivationService } from "../../services/account/activation.service";
import { EvmActivationService } from "../../services/account/evm-activation.service";
import { RelayerModule } from "../relayer/relayer.module";
import { AgentPaymentDispatchModule } from "../../services/agent-payments/agent-payment-dispatch.module";

@Module({
  imports: [SharedModule, ChainModule, FeeModule, RelayerModule, AgentPaymentDispatchModule],
  controllers: [AccountController],
  providers: [AccountService, ActivationService, EvmActivationService],
  exports: [ActivationService, EvmActivationService],
})
export class AccountModule {}