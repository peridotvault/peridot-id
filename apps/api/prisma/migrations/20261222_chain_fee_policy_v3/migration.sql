-- Fee-policy v3: EVM 10% (1000 bps); Solana settles a flat 10_000 lamports
-- (mirrored in the SVM program and shared/solana-relay.ts). Additive row;
-- v1/v2 rows stay frozen for in-flight signed quotes.
INSERT INTO "chain_fee_policies" ("version", "bps", "active", "fxSource", "updatedAt")
VALUES (3, 1000, true, 'FALLBACK_STATIC', CURRENT_TIMESTAMP)
ON CONFLICT ("version") DO NOTHING;

UPDATE "chain_fee_policies" SET "active" = ("version" = 3);
