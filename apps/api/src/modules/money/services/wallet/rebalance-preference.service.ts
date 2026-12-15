import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../../../../shared/db/prisma.service";

const BUCKETS = new Set(["Crypto", "Crypto ETFs", "Stablecoins", "Gold", "Stocks", "Equity ETFs"]);
const SYMBOL = /^[A-Za-z0-9._-]{1,24}$/;

export interface RebalancePreferenceView {
  riskLevel: number | null;
  targets: Partial<Record<string, string[]>>;
  updatedAt: string | null;
}

/** Validate free-form targets before storing: known buckets, bounded token lists. */
export function sanitizeTargets(raw: unknown): Partial<Record<string, string[]>> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("targets must be an object");
  const out: Partial<Record<string, string[]>> = {};
  for (const [bucket, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!BUCKETS.has(bucket)) throw new BadRequestException(`Unknown bucket: ${bucket}`);
    if (!Array.isArray(list) || list.length > 20) throw new BadRequestException("targets must be token symbol arrays");
    const symbols: string[] = [];
    for (const item of list) {
      if (typeof item !== "string" || !SYMBOL.test(item)) throw new BadRequestException("Invalid token symbol");
      const symbol = item.toUpperCase();
      if (!symbols.includes(symbol)) symbols.push(symbol);
    }
    if (symbols.length > 0) out[bucket] = symbols.slice(0, 10);
  }
  return out;
}

@Injectable()
export class RebalancePreferenceService {
  constructor(private readonly prisma: PrismaService) {}

  async get(pid: string): Promise<RebalancePreferenceView> {
    const row = await this.prisma.rebalancePreference.findUnique({ where: { pid } });
    const targets = row ? sanitizeTargets(row.targets) : {};
    return {
      riskLevel: row?.riskLevel ?? null,
      targets,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  async save(
    pid: string,
    input: { riskLevel?: number; targets?: unknown },
  ): Promise<RebalancePreferenceView> {
    const riskLevel = input.riskLevel !== undefined
      ? (() => {
          if (!Number.isFinite(input.riskLevel)) throw new BadRequestException("riskLevel must be a number");
          return Math.min(10, Math.max(1, Math.round(input.riskLevel * 2) / 2));
        })()
      : undefined;
    const targets = input.targets !== undefined ? sanitizeTargets(input.targets) : undefined;
    // Only write the fields this request carries: saving risk and targets in
    // parallel must not overwrite each other with a stale read.
    const row = await this.prisma.rebalancePreference.upsert({
      where: { pid },
      create: { pid, riskLevel: riskLevel ?? null, targets: targets ?? {} },
      update: {
        ...(riskLevel !== undefined ? { riskLevel } : {}),
        ...(targets !== undefined ? { targets } : {}),
      },
    });
    return {
      riskLevel: row.riskLevel ?? null,
      targets: sanitizeTargets(row.targets),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
