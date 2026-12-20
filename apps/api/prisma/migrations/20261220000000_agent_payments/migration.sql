-- Agent Payments (PRD §3/§5/§6): durable payment intents, execution attempts
-- and append-only audit events. Additive only; separate from withdrawal
-- `intents` and fiat `fiat_payments`. Amounts are integer base units stored as
-- NUMERIC(78,0) (int64 cannot hold ordinary 18-decimal token amounts); every
-- timestamp is TIMESTAMPTZ(3). No private keys or bearer tokens.

-- CreateEnum
CREATE TYPE "AgentPaymentStatus" AS ENUM ('preparing', 'pending_approval', 'approved', 'rejected', 'expired', 'cancelled', 'submitting', 'submitted', 'settling', 'completed', 'refunded', 'reconciliation_required', 'failed');

-- CreateTable
CREATE TABLE "agent_payment_intents" (
    "id" TEXT NOT NULL,
    "pid" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "apiOrigin" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "requestTerms" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "AgentPaymentStatus" NOT NULL DEFAULT 'preparing',
    "sourceAccountId" TEXT NOT NULL,
    "sourceAddress" TEXT NOT NULL,
    "sourceChain" TEXT NOT NULL,
    "sourceAsset" TEXT NOT NULL,
    "amount" NUMERIC(78,0) NOT NULL,
    "amountMode" TEXT NOT NULL,
    "destinationChain" TEXT NOT NULL,
    "destinationAsset" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "privacyMode" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerVersion" TEXT NOT NULL,
    "providerQuoteId" TEXT,
    "providerQuoteVersion" TEXT,
    "providerRef" TEXT,
    "quote" JSONB,
    "depositAddress" TEXT,
    "refundAddress" TEXT,
    "feeAsset" TEXT,
    "feeAmount" NUMERIC(78,0),
    "maxFeeAmount" NUMERIC(78,0),
    "sourceAmount" NUMERIC(78,0),
    "destinationAmount" NUMERIC(78,0),
    "destinationMinAmount" NUMERIC(78,0),
    "approvalDigest" TEXT,
    "fundingPlan" JSONB,
    "dispatchClaimId" TEXT,
    "signedOperationRef" TEXT,
    "chainTxHash" TEXT,
    "outcome" JSONB,
    "quoteExpiresAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "executionExpiresAt" TIMESTAMPTZ(3),
    "approvedAt" TIMESTAMPTZ(3),
    "rejectedAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "refundedAt" TIMESTAMPTZ(3),
    "failedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_payment_intents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_payment_intents_amount_nonnegative" CHECK ("amount" >= 0),
    CONSTRAINT "agent_payment_intents_feeAmount_nonnegative" CHECK ("feeAmount" IS NULL OR "feeAmount" >= 0),
    CONSTRAINT "agent_payment_intents_maxFeeAmount_nonnegative" CHECK ("maxFeeAmount" IS NULL OR "maxFeeAmount" >= 0),
    CONSTRAINT "agent_payment_intents_sourceAmount_nonnegative" CHECK ("sourceAmount" IS NULL OR "sourceAmount" >= 0),
    CONSTRAINT "agent_payment_intents_destinationAmount_nonnegative" CHECK ("destinationAmount" IS NULL OR "destinationAmount" >= 0),
    CONSTRAINT "agent_payment_intents_destinationMinAmount_nonnegative" CHECK ("destinationMinAmount" IS NULL OR "destinationMinAmount" >= 0)
);

-- CreateTable
CREATE TABLE "agent_payment_attempts" (
    "id" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "dispatchClaimId" TEXT,
    "status" TEXT NOT NULL,
    "chainTxHash" TEXT,
    "signedOperationRef" TEXT,
    "providerRef" TEXT,
    "boundOperationHash" TEXT,
    "boundOperation" JSONB,
    "sendAdmittedAt" TIMESTAMPTZ(3),
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_payment_events" (
    "id" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "attemptId" TEXT,
    "type" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_payment_intents_dispatchClaimId_key" ON "agent_payment_intents"("dispatchClaimId");

-- CreateIndex
CREATE INDEX "agent_payment_intents_pid_createdAt_idx" ON "agent_payment_intents"("pid", "createdAt");

-- CreateIndex
CREATE INDEX "agent_payment_intents_clientId_grantId_createdAt_idx" ON "agent_payment_intents"("clientId", "grantId", "createdAt");

-- CreateIndex
CREATE INDEX "agent_payment_intents_status_expiresAt_idx" ON "agent_payment_intents"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "agent_payment_intents_pid_clientId_grantId_environment_idem_key" ON "agent_payment_intents"("pid", "clientId", "grantId", "environment", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "agent_payment_attempts_dispatchClaimId_key" ON "agent_payment_attempts"("dispatchClaimId");

-- CreateIndex
CREATE INDEX "agent_payment_attempts_intentId_createdAt_idx" ON "agent_payment_attempts"("intentId", "createdAt");

-- CreateIndex
CREATE INDEX "agent_payment_attempts_chainTxHash_idx" ON "agent_payment_attempts"("chainTxHash");

-- CreateIndex
CREATE UNIQUE INDEX "agent_payment_attempts_intentId_attemptNo_key" ON "agent_payment_attempts"("intentId", "attemptNo");

-- CreateIndex
CREATE INDEX "agent_payment_events_intentId_createdAt_idx" ON "agent_payment_events"("intentId", "createdAt");

-- AddForeignKey
ALTER TABLE "agent_payment_intents" ADD CONSTRAINT "agent_payment_intents_pid_fkey" FOREIGN KEY ("pid") REFERENCES "identities"("pid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_payment_attempts" ADD CONSTRAINT "agent_payment_attempts_intentId_fkey" FOREIGN KEY ("intentId") REFERENCES "agent_payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_payment_events" ADD CONSTRAINT "agent_payment_events_intentId_fkey" FOREIGN KEY ("intentId") REFERENCES "agent_payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_payment_events" ADD CONSTRAINT "agent_payment_events_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "agent_payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only audit trail: update/delete are rejected at the database boundary.
CREATE FUNCTION "agent_payment_events_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'agent_payment_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "agent_payment_events_no_update_delete"
BEFORE UPDATE OR DELETE ON "agent_payment_events"
FOR EACH ROW EXECUTE FUNCTION "agent_payment_events_append_only"();
