import { Module } from "@nestjs/common";
import { AgentPaymentDispatchModule } from "./agent-payment-dispatch.module";
import { AgentPaymentsService } from "./agent-payments.service";

/**
 * Service-layer DI module: registers the coordinator service so the api layer
 * never imports repositories directly (architecture boundary).
 */
@Module({
  imports: [AgentPaymentDispatchModule],
  providers: [AgentPaymentsService],
  exports: [AgentPaymentsService],
})
export class AgentPaymentsProvidersModule {}
