// N1 regression: the real Nest module graph (API module → coordinator
// providers → dispatch module → payments integration) must resolve
// PAYMENT_PROVIDER and compile AgentPaymentsService. Only infrastructure
// (Prisma / security audit) is mocked; no service is instantiated by hand.
import { ConfigModule } from "@nestjs/config";
import { ThrottlerModule } from "@nestjs/throttler";
import { Test } from "@nestjs/testing";
import { AgentPaymentsModule } from "../../../../../src/modules/money/api/agent-payments/agent-payments.module";
import { AgentPaymentsService } from "../../../../../src/modules/money/services/agent-payments/agent-payments.service";
import { AgentPaymentDispatchGate } from "../../../../../src/modules/money/services/agent-payments/agent-payment-dispatch.gate";
import { PAYMENT_PROVIDER } from "../../../../../src/integrations/payments/payment-provider";
import { AgentPaymentsRepository } from "../../../../../src/modules/money/repositories/agent-payments/agent-payments.repository";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";

describe("AgentPaymentsModule DI graph (N1)", () => {
  it("compiles the real provider/dispatch/module wiring with only infrastructure mocked", async () => {
    const fakePrisma = {
      $connect: jest.fn(async () => undefined),
      $disconnect: jest.fn(async () => undefined),
      $transaction: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ThrottlerModule.forRoot([{ ttl: 60000, limit: 1000 }]),
        AgentPaymentsModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(fakePrisma)
      .overrideProvider(SecurityEventService)
      .useValue({ log: jest.fn(async () => undefined) })
      .compile();

    // Resolving the coordinator proves PAYMENT_PROVIDER crosses the module
    // boundary through AgentPaymentDispatchModule's export (the N1 failure).
    const service = moduleRef.get(AgentPaymentsService);
    expect(service).toBeInstanceOf(AgentPaymentsService);
    expect(moduleRef.get(AgentPaymentDispatchGate)).toBeInstanceOf(AgentPaymentDispatchGate);
    expect(moduleRef.get(AgentPaymentsRepository)).toBeInstanceOf(AgentPaymentsRepository);
    const provider = moduleRef.get(PAYMENT_PROVIDER);
    expect(provider).toBeDefined();
    expect(typeof provider.getStatus).toBe("function");
    await moduleRef.close();
  });
});
