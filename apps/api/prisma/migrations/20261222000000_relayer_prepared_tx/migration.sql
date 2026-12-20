-- N8-A: persist the exact signed relayer envelope before broadcast so recovery
-- reuses identical bytes instead of signing a new envelope. Expand-only.
ALTER TABLE "relayer_broadcasts" ADD COLUMN "preparedSignature" TEXT;
ALTER TABLE "relayer_broadcasts" ADD COLUMN "preparedRaw" TEXT;
ALTER TABLE "relayer_broadcasts" ADD COLUMN "broadcastStartedAt" TIMESTAMPTZ(3);
