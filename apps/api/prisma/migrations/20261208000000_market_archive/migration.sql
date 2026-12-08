CREATE TABLE "market_cache" (
  "key" TEXT PRIMARY KEY, "value" JSONB NOT NULL, "fetchedAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE TABLE "market_price_points" (
  "asset" TEXT NOT NULL, "resolution" INTEGER NOT NULL, "at" TIMESTAMPTZ(3) NOT NULL,
  "priceUsd" DECIMAL(38,18) NOT NULL, "source" TEXT NOT NULL,
  PRIMARY KEY ("asset", "resolution", "at")
);

CREATE INDEX "fiat_ledger_entries_pid_replaySeq_idx" ON "fiat_ledger_entries"("pid", "replaySeq");
