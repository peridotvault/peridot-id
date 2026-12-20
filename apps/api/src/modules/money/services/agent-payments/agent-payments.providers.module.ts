import { Module } from "@nestjs/common";
import { PaymentsIntegrationModule } from "../../../../integrations/payments/payments-integration.module";
import { SharedModule } from "../../../../shared/shared.module";
import { AgentPaymentsRepository } from "../../repositories/agent-payments/agent-payments.repository";
import { AgentPaymentsService } from "./agent-payments.service";

/**
 * Service-layer DI module: registers the repository and service so the api
 * layer never imports repositories directly (architecture boundary).
 */
@Module({
  imports: [SharedModule, PaymentsIntegrationModule],
  providers: [AgentPaymentsService, AgentPaymentsRepository],
  exports: [AgentPaymentsService],
})
export class AgentPaymentsProvidersModule {}
