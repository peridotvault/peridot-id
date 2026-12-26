-- Wallet-reported provider display name (e.g. "Rabby Wallet", "Solflare") for
-- wallets that are not in the login-provider catalogue. Attribution only:
-- authentication still rides on the chain address + signature proof.
ALTER TABLE "identity_credentials" ADD COLUMN "walletName" TEXT;
ALTER TABLE "wallet_auth_challenges" ADD COLUMN "walletName" TEXT;
ALTER TABLE "claim_tickets" ADD COLUMN "walletName" TEXT;
