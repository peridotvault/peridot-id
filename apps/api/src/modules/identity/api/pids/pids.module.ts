import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { ClaimService } from "../../services/auth/claim.service";
import { PidsController } from "./pids.controller";
import { PidsService } from "../../services/pids/pids.service";

@Module({
  imports: [SharedModule],
  controllers: [PidsController],
  providers: [ClaimService, PidsService],
  exports: [PidsService],
})
export class PidsModule {}
