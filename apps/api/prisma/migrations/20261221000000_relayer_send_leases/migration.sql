-- N8: exclusive in-flight broadcast owner lease per relayer slot. Expand-only.
ALTER TABLE "relayer_broadcasts" ADD COLUMN "sendLeaseToken" TEXT;
ALTER TABLE "relayer_broadcasts" ADD COLUMN "sendLeaseUntil" TIMESTAMPTZ(3);
