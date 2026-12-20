import { Module } from "@nestjs/common";
import { PaymentsIntegrationModule } from "../../../../integrations/payments/payments-integration.module";
import { SharedModule } from "../../../../shared/shared.module";
import { AgentPaymentsRepository } from "../../repositories/agent-payments/agent-payments.repository";
import { AgentPaymentDispatchGate } from "./agent-payment-dispatch.gate";

/**
 * Shared money-domain agent-payment funding gate (repository + gate). Imported
 * by the coordinator module and by wallet/account funding modules so every
 * funding path uses the same live pre-dispatch check and atomic dispatch claim.
 */
@Module({
  imports: [SharedModule, PaymentsIntegrationModule],
  providers: [AgentPaymentsRepository, AgentPaymentDispatchGate],
  exports: [AgentPaymentsRepository, AgentPaymentDispatchGate],
})
export class AgentPaymentDispatchModule {}
