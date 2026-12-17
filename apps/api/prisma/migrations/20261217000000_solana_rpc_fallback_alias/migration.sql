-- Additional server-reachable Solana mainnet RPC fallback for token discovery.
-- The official mainnet-beta public endpoint rate-limits shared IPs; the
-- api.mainnet.solana.com alias gives the API a second server-side candidate.
UPDATE "chains"
SET "rpcUrls" = array_append(COALESCE("rpcUrls", ARRAY[]::text[]), 'https://api.mainnet.solana.com')
WHERE "namespace" = 'solana'
  AND "isTestnet" = false
  AND NOT ('https://api.mainnet.solana.com' = ANY(COALESCE("rpcUrls", ARRAY[]::text[])));
