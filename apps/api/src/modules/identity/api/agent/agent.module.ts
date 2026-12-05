import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { ChainModule } from "../../../../integrations/chain/chain.module";
import { AgentController } from "./agent.controller";
import { AgentLinkService } from "../../services/agent/agent-link.service";

@Module({
  imports: [ChainModule, SharedModule],
  controllers: [AgentController],
  providers: [AgentLinkService],
  exports: [AgentLinkService],
})
export class AgentModule {}
