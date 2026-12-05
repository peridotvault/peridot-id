-- Backfill the wallet brand for credentials linked before the column existed
-- (2026-12-03). Evidence: the wallet challenge recorded which brand answered
-- for that address. Idempotent — only rows still NULL are touched, and only
-- brands that exist in `providers` (FK).
UPDATE "identity_credentials" c
SET "providerCode" = src."providerCode"
FROM (
  SELECT DISTINCT ON ("namespace", "address") "namespace", "address", "providerCode"
  FROM "wallet_auth_challenges"
  WHERE "providerCode" IS NOT NULL
    AND "providerCode" IN (SELECT "code" FROM "providers")
  ORDER BY "namespace", "address", "createdAt" DESC
) src
WHERE c."provider" = src."namespace"
  AND c."providerUserId" = src."address"
  AND c."providerCode" IS NULL;
