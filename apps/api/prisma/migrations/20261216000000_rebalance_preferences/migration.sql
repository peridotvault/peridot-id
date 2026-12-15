CREATE TABLE "rebalance_preferences" (
  "pid" TEXT PRIMARY KEY,
  "riskLevel" DOUBLE PRECISION,
  "targets" JSONB NOT NULL DEFAULT '{}',
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "rebalance_preferences_pid_fkey" FOREIGN KEY ("pid") REFERENCES "identities"("pid") ON DELETE CASCADE ON UPDATE CASCADE
);
