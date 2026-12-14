import type { WalletTransaction } from "@peridotvault/pid-types";

/** Canonical asset identity (SOL or mint), never display symbol. */
export function transfersOf(txs: WalletTransaction[], asset: string) {
  return txs.filter((t) => t.asset === asset && t.status === "confirmed" && t.amount !== null && /^(0*[1-9][0-9]*)$/.test(t.amount) && (t.direction === "in" || t.direction === "out"))
    .map((t) => ({ id: t.id, at: Date.parse(t.createdAt), amount: t.amount!, direction: t.direction as "in" | "out", trade: t.trade ?? null, tx: t }))
    .filter((t) => Number.isFinite(t.at)).sort((a, b) => a.at - b.at);
}
