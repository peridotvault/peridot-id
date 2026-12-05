-- Agent integration S2 (docs/plan/07-agent-integration.md): MCP OAuth surface.
-- Additive only: four new tables, no change to identity, credential, chain-account,
-- transaction or fiat rows. Every credential here is hashed at rest; an access
-- token is a JWT whose audience is the /mcp resource URL, never a session audience.

-- CreateEnum
CREATE TYPE "McpOAuthRequestStatus" AS ENUM ('pending', 'approved', 'denied');

-- CreateEnum
CREATE TYPE "McpOAuthGrantStatus" AS ENUM ('active', 'revoked');

-- CreateTable
CREATE TABLE "mcp_oauth_requests" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "scopes" TEXT[],
    "state" TEXT,
    "codeChallenge" TEXT NOT NULL,
    "status" "McpOAuthRequestStatus" NOT NULL DEFAULT 'pending',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_oauth_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_oauth_codes" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "pid" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "scopes" TEXT[],
    "accountIds" TEXT[],
    "codeChallenge" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_oauth_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_oauth_grants" (
    "id" TEXT NOT NULL,
    "pid" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "scopes" TEXT[],
    "accountIds" TEXT[],
    "status" "McpOAuthGrantStatus" NOT NULL DEFAULT 'active',
    "lastUsedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_oauth_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_oauth_refresh_tokens" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "rotatedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_oauth_refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mcp_oauth_requests_expiresAt_idx" ON "mcp_oauth_requests"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_oauth_codes_codeHash_key" ON "mcp_oauth_codes"("codeHash");

-- CreateIndex
CREATE INDEX "mcp_oauth_codes_expiresAt_idx" ON "mcp_oauth_codes"("expiresAt");

-- CreateIndex
CREATE INDEX "mcp_oauth_codes_pid_idx" ON "mcp_oauth_codes"("pid");

-- CreateIndex
CREATE INDEX "mcp_oauth_grants_pid_idx" ON "mcp_oauth_grants"("pid");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_oauth_refresh_tokens_tokenHash_key" ON "mcp_oauth_refresh_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "mcp_oauth_refresh_tokens_grantId_idx" ON "mcp_oauth_refresh_tokens"("grantId");

-- AddForeignKey
ALTER TABLE "mcp_oauth_refresh_tokens" ADD CONSTRAINT "mcp_oauth_refresh_tokens_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "mcp_oauth_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
