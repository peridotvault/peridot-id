// Public read of Insight Asset Classification — Research v1 (DB-backed).
// Rows are written by prisma/seed-asset-classification.ts; reads fail open
// to an empty catalog so a missing table never breaks the wallet page.
import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../shared/db/prisma.service";

@Injectable()
export class AssetClassificationService {
  constructor(private readonly prisma: PrismaService) {}

  async catalog(filters: { classKey?: string; q?: string; take?: number } = {}) {
    try {
      const [classes, assets] = await Promise.all([
        this.prisma.assetClassResearch.findMany({
          include: { horizons: { orderBy: { years: "asc" } } },
          orderBy: { key: "asc" },
        }),
        this.prisma.assetClassification.findMany({
          where: {
            ...(filters.classKey ? { classKey: filters.classKey } : {}),
            ...(filters.q
              ? {
                  OR: [
                    { symbol: { contains: filters.q, mode: "insensitive" } },
                    { name: { contains: filters.q, mode: "insensitive" } },
                  ],
                }
              : {}),
          },
          orderBy: [{ rank: "asc" }, { symbol: "asc" }],
          ...(filters.take ? { take: filters.take } : {}),
        }),
      ]);
      return {
        version: 1,
        classes: classes.map((c) => ({
          key: c.key,
          label: c.label,
          risk: c.risk,
          annualReturn: c.annualReturn,
          volatility: c.volatility,
          note: c.note,
          sources: c.sources,
          horizons: c.horizons.map((h) => ({
            years: h.years,
            count: h.count,
            losses: h.losses,
            median: h.median,
            low: h.low,
            high: h.high,
            worst: { value: h.worstValue, start: h.worstStart, end: h.worstEnd },
            best: { value: h.bestValue, start: h.bestStart, end: h.bestEnd },
          })),
          updatedAt: c.updatedAt.toISOString(),
        })),
        assets: assets.map((a) => ({
          key: a.assetKey,
          symbol: a.symbol,
          name: a.name,
          classKey: a.classKey,
          imageUrl: a.imageUrl,
          marketCapUsd: a.marketCapUsd,
          rank: a.rank,
          source: a.source,
        })),
      };
    } catch {
      return { version: 1, classes: [], assets: [] };
    }
  }
}
