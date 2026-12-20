import { Module } from "@nestjs/common";
import { PAYMENT_PROVIDER } from "./payment-provider";
import { MockPaymentProvider } from "./mock-payment-provider";

/**
 * Phase 1 provider wiring: the local mock adapter only. The validated live
 * provider adapter (PRD Phase 3) is gated on Phase 0 evidence and is not
 * registered here.
 */
@Module({
  providers: [MockPaymentProvider, { provide: PAYMENT_PROVIDER, useExisting: MockPaymentProvider }],
  exports: [PAYMENT_PROVIDER, MockPaymentProvider],
})
export class PaymentsIntegrationModule {}
