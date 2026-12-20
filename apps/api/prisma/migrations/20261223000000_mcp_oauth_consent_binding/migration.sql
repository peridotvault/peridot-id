-- L1 (MCP security audit): bind a pending consent request to the identity that
-- loaded the consent view. Additive/nullable; existing pending rows are
-- unbound and rejected at consent POST until loaded by the owner.
ALTER TABLE "mcp_oauth_requests" ADD COLUMN "viewedPid" TEXT;
ALTER TABLE "mcp_oauth_requests" ADD COLUMN "viewedAt" TIMESTAMPTZ(3);
