-- Agent integration S1 (docs/plan/07-agent-integration.md): Agent ID attachment.
-- Additive only: two new tables, no change to identity, credential, chain-account,
-- transaction or fiat rows. `agent_identity_links` proves control of an external
-- holder address; it is never a login credential or smart-account authority.

-- CreateEnum
CREATE TYPE "AgentLinkStatus" AS ENUM ('proof_verified', 'active', 'revoked');

-- CreateTable
CREATE TABLE "agent_identity_links" (
    "id" TEXT NOT NULL,
    "pid" TEXT NOT NULL,
    "chainId" TEXT NOT NULL,
    "chainNumber" INTEGER NOT NULL,
    "agentContract" TEXT NOT NULL,
    "holderAddress" TEXT NOT NULL,
    "reportedName" TEXT NOT NULL,
    "commitment" TEXT NOT NULL,
    "status" "AgentLinkStatus" NOT NULL DEFAULT 'proof_verified',
    "holderVerifiedAt" TIMESTAMPTZ(3),
    "verifiedBlock" BIGINT,
    "registryTxHash" TEXT,
    "registryBlock" BIGINT,
    "registryBlockHash" TEXT,
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_identity_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_link_challenges" (
    "id" TEXT NOT NULL,
    "pid" TEXT NOT NULL,
    "chainId" TEXT NOT NULL,
    "chainNumber" INTEGER NOT NULL,
    "agentContract" TEXT NOT NULL,
    "holderAddress" TEXT NOT NULL,
    "reportedName" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "typedData" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_link_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_identity_links_pid_idx" ON "agent_identity_links"("pid");

-- CreateIndex
CREATE INDEX "agent_identity_links_chainId_idx" ON "agent_identity_links"("chainId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_link_challenges_nonce_key" ON "agent_link_challenges"("nonce");

-- CreateIndex
CREATE INDEX "agent_link_challenges_pid_idx" ON "agent_link_challenges"("pid");

-- CreateIndex
CREATE INDEX "agent_link_challenges_expiresAt_idx" ON "agent_link_challenges"("expiresAt");

-- Active-link uniqueness: one attachment per PID and one per holder address.
-- Partial indexes because Prisma cannot express a predicate, and a revoked row
-- must not block a later re-link. `status <> 'revoked'` (not `= 'active'`) so a
-- row still awaiting its registry event also reserves the holder — two
-- concurrent completions cannot both create a pending attachment either.
CREATE UNIQUE INDEX "agent_identity_links_one_live_per_pid"
    ON "agent_identity_links"("pid") WHERE "status" <> 'revoked';
CREATE UNIQUE INDEX "agent_identity_links_one_live_per_holder"
    ON "agent_identity_links"("chainId", "agentContract", "holderAddress") WHERE "status" <> 'revoked';

-- AddForeignKey
ALTER TABLE "agent_identity_links" ADD CONSTRAINT "agent_identity_links_pid_fkey" FOREIGN KEY ("pid") REFERENCES "identities"("pid") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_identity_links" ADD CONSTRAINT "agent_identity_links_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "chains"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_link_challenges" ADD CONSTRAINT "agent_link_challenges_pid_fkey" FOREIGN KEY ("pid") REFERENCES "identities"("pid") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_link_challenges" ADD CONSTRAINT "agent_link_challenges_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "chains"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
