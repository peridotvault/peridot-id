-- N8-A: persist the exact signed relayer envelope before broadcast so recovery
-- reuses identical bytes instead of signing a new envelope. Expand-only.
ALTER TABLE "relayer_broadcasts" ADD COLUMN "preparedSignature" TEXT;
ALTER TABLE "relayer_broadcasts" ADD COLUMN "preparedRaw" TEXT;
ALTER TABLE "relayer_broadcasts" ADD COLUMN "broadcastStartedAt" TIMESTAMPTZ(3);

-- N11: creation-protocol marker. New code stamps `2` atomically at slot
-- creation (`claimSlot`); rows created before this migration keep NULL and are
-- legacy-ambiguous. `planSlotSend` never treats a NULL/unknown-protocol slot as
-- fresh after lease expiry: it refuses/park unless an exact persisted prepared
-- identity is recovered. Rollout: drain old API processes before enabling the
-- new code (old processes create rows without the marker, which new code then
-- treats conservatively); legacy ambiguous slots need exact persisted identity
-- recovery or conclusive on-chain non-landing evidence from an operator before
-- they are resolved. There is no automatic backfill — backfilling would claim a
-- never-sent proof that does not exist.
ALTER TABLE "relayer_broadcasts" ADD COLUMN "sendProtocol" INTEGER;

-- N10: Solana first-action fallback activation leg. Its own persisted signed
-- envelope identity, distinct from the withdrawal/spend identity (`prepared*`)
-- so an activation signature is never attributed as funding/deposit
-- provenance. `activationStartedAt` is set owner-fenced before signing and is
-- never cleared while the activation leg is in flight.
ALTER TABLE "relayer_broadcasts" ADD COLUMN "activationStartedAt" TIMESTAMPTZ(3);
ALTER TABLE "relayer_broadcasts" ADD COLUMN "activationPreparedSignature" TEXT;
ALTER TABLE "relayer_broadcasts" ADD COLUMN "activationPreparedRaw" TEXT;
