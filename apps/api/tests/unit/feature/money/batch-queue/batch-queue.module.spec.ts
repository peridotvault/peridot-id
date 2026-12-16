// Module-wiring regression spec (ANT-766 QA blocker): BatchQueueModule must
// boot under Nest DI. The interface-typed 5th ctor param previously emitted
// an `Object` provider token, crashing app startup with
// UnknownDependenciesException while unit specs (manual `new`) stayed green.
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { ChainRegistryService } from "../../../../../src/integrations/chain/chain-registry.service";
import { TokenRegistryService } from "../../../../../src/integrations/chain/token-registry.service";
import { WasabiStorageService } from "../../../../../src/shared/wasabi-storage";
import { FeePolicyService } from "../../../../../src/modules/money/services/fee/fee-policy.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";
import { BatchQueueController } from "../../../../../src/modules/money/api/batch-queue/batch-queue.controller";
import { BATCH_PORTS, BatchQueueService } from "../../../../../src/modules/money/services/batch-queue/batch-queue.service";
import { BatchQueueModule } from "../../../../../src/modules/money/api/batch-queue/batch-queue.module";

describe("BatchQueueModule wiring (ANT-766 blocker)", () => {
  it("resolves the controller and service under Nest DI", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: "default", ttl: 60000, limit: 100 }]), BatchQueueModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        queuedBatch: {},
        $connect: jest.fn(async () => {}),
        $disconnect: jest.fn(async () => {}),
      })
      .overrideProvider(ChainRegistryService)
      .useValue({ selectionFromReferenceOrThrow: jest.fn() })
      .overrideProvider(FeePolicyService)
      .useValue({
        activePolicy: jest.fn(async () => ({ version: 2, bps: 5000 })),
        recordSubsidy: jest.fn(),
      })
      .overrideProvider(SecurityEventService)
      .useValue({ log: jest.fn() })
      .useMocker((token) => {
        if (token === ConfigService) return { get: jest.fn() };
        if (token === TokenRegistryService) return {};
        if (token === WasabiStorageService) return {};
      })
      .compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    expect(moduleRef.get(BatchQueueService)).toBeDefined();
    expect(moduleRef.get(BatchQueueController)).toBeDefined();
    // The ports binding is the production factory (provisioned per call —
    // unset relayer/registry rows fail closed); it must resolve under DI.
    expect(moduleRef.get(BATCH_PORTS)).toBeDefined();
    await app.close();
  });
});
