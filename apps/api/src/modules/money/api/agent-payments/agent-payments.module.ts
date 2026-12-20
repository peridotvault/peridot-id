import { Module } from "@nestjs/common";
import { AgentPaymentsProvidersModule } from "../../services/agent-payments/agent-payments.providers.module";
import { AgentPaymentsController } from "./agent-payments.controller";

@Module({
  imports: [AgentPaymentsProvidersModule],
  controllers: [AgentPaymentsController],
  exports: [AgentPaymentsProvidersModule],
})
export class AgentPaymentsModule {}
