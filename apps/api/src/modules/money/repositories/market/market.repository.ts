import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../../shared/db/prisma.service";

@Injectable()
export class MarketRepository {
  constructor(private readonly db: PrismaService) {}
  async get(key: string) {
    const row = await this.db.marketCache.findUnique({ where: { key } });
    return row ? { at: row.fetchedAt.getTime(), value: row.value } : null;
  }
  async put(key: string, value: unknown, at: number) {
    const data = { value: JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue, fetchedAt: new Date(at) };
    await this.db.marketCache.upsert({ where: { key }, create: { key, ...data }, update: data });
  }
  async delete(key: string) {
    await this.db.marketCache.deleteMany({ where: { key } });
  }
  async points(asset: string, resolution: number, from: number, to: number): Promise<[number, number][]> {
    const rows = await this.db.marketPricePoint.findMany({ where: { asset, resolution, at: { gte: new Date(from), lte: new Date(to) } }, orderBy: { at: "asc" }, take: 10000 });
    return rows.map((r) => [r.at.getTime(), Number(r.priceUsd)]);
  }
  async savePoints(asset: string, resolution: number, source: string, points: [number, number][]) {
    // Fixed buckets avoid unbounded trailing observations. Re-fetch overlap can correct old buckets.
    const buckets = new Map<number, number>();
    for (const [at, price] of points) buckets.set(Math.floor(at / resolution) * resolution, price);
    const entries = [...buckets];
    for (let i = 0; i < entries.length; i += 200) {
      await this.db.$transaction(entries.slice(i, i + 200).map(([t, priceUsd]) => {
        const at = new Date(t);
        return this.db.marketPricePoint.upsert({ where: { asset_resolution_at: { asset, resolution, at } }, create: { asset, resolution, at, priceUsd, source }, update: { priceUsd, source } });
      }));
    }
  }
}
