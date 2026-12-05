import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { FeePolicyController } from "./fee-policy.controller";
import { FeePolicyService } from "../../services/fee/fee-policy.service";

@Module({
  imports: [SharedModule],
  controllers: [FeePolicyController],
  providers: [FeePolicyService],
  exports: [FeePolicyService],
})
export class FeeModule {}
