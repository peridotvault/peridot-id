-- Server-side Solana reads use the registry RPC list. publicnode blocks
-- getTokenAccountsByOwner ("Request blocked"), so append the server-reachable
-- official mainnet endpoint as a failover target for token discovery.
UPDATE "chains"
SET "rpcUrls" = array_append(COALESCE("rpcUrls", ARRAY[]::text[]), 'https://api.mainnet-beta.solana.com')
WHERE "namespace" = 'solana'
  AND "isTestnet" = false
  AND NOT ('https://api.mainnet-beta.solana.com' = ANY(COALESCE("rpcUrls", ARRAY[]::text[])));
