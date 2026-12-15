import { BadRequestException } from "@nestjs/common";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { RebalancePreferenceService } from "../../../../../src/modules/money/services/wallet/rebalance-preference.service";

function setup() {
  const prisma = {
    rebalancePreference: {
      findUnique: jest.fn(async () => ({
        riskLevel: 6,
        targets: { Crypto: ["SOL"] },
        updatedAt: new Date("2026-12-16T00:00:00Z"),
      })),
      upsert: jest.fn(async ({ create, update }: any) => ({
        riskLevel: update.riskLevel ?? create.riskLevel ?? 6,
        targets: update.targets ?? create.targets ?? {},
        updatedAt: new Date("2026-12-16T00:00:00Z"),
      })),
    },
  };
  return { service: new RebalancePreferenceService(prisma as unknown as PrismaService), prisma };
}

describe("RebalancePreferenceService", () => {
  it("writes only the requested field so parallel risk/target saves don't clobber each other", async () => {
    const { service, prisma } = setup();
    await service.save("ifal@pid", { riskLevel: 7.5 });
    expect(prisma.rebalancePreference.upsert).toHaveBeenCalledWith({
      where: { pid: "ifal@pid" },
      create: { pid: "ifal@pid", riskLevel: 7.5, targets: {} },
      update: { riskLevel: 7.5 },
    });
    await service.save("ifal@pid", { targets: { Stablecoins: ["usdc", "USDT"] } });
    expect(prisma.rebalancePreference.upsert).toHaveBeenLastCalledWith({
      where: { pid: "ifal@pid" },
      create: { pid: "ifal@pid", riskLevel: null, targets: { Stablecoins: ["USDC", "USDT"] } },
      update: { targets: { Stablecoins: ["USDC", "USDT"] } },
    });
  });

  it("validates buckets, symbols and risk bounds", async () => {
    const { service } = setup();
    await expect(service.save("ifal@pid", { targets: { Unknown: ["SOL"] } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.save("ifal@pid", { targets: { Crypto: ["bad symbol!"] } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.save("ifal@pid", { riskLevel: Number.NaN })).rejects.toBeInstanceOf(BadRequestException);
  });
});
