-- Remove the Binance Agent ID attachment (feature retired). No caller remains:
-- the wallet, API, MCP tools and SDK no longer read these rows.
DROP TABLE "agent_link_challenges";
DROP TABLE "agent_identity_links";
DROP TYPE "AgentLinkStatus";
