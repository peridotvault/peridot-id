import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { ChainModule } from "../../../../integrations/chain/chain.module";
import { IntentController } from "./intent.controller";
import { IntentService } from "../../services/intent/intent.service";

@Module({
  imports: [SharedModule, ChainModule],
  controllers: [IntentController],
  providers: [IntentService],
})
export class IntentModule {}