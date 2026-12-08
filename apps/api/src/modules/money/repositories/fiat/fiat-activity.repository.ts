import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../../../shared/db/prisma.service";
@Injectable()
export class FiatActivityRepository {
  constructor(private readonly db: PrismaService) {}
  async page(pid: string, limit: number, before?: string) {
    const cursor = before ? await this.db.fiatLedgerEntry.findFirst({ where: { id: before, pid }, select: { replaySeq: true } }) : null;
    if (before && !cursor?.replaySeq) return { rows: [], nextCursor: null };
    const rows = await this.db.fiatLedgerEntry.findMany({
      where: { pid, ...(cursor?.replaySeq ? { replaySeq: { lt: cursor.replaySeq } } : {}) },
      orderBy: { replaySeq: "desc" }, take: limit + 1,
      select: { id: true, kind: true, entryGroup: true, counterpartyPid: true, amountIdr: true, direction: true, status: true, createdAt: true },
    });
    return { rows: rows.slice(0, limit).map((r) => ({ ...r, amountIdr: r.amountIdr.toString(), createdAt: r.createdAt.toISOString() })), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
  }
}
