-- Wallet brand behind a wallet credential (provider is only the chain domain).
ALTER TABLE "identity_credentials" ADD COLUMN "providerCode" TEXT;

-- AddForeignKey
ALTER TABLE "identity_credentials" ADD CONSTRAINT "identity_credentials_providerCode_fkey" FOREIGN KEY ("providerCode") REFERENCES "providers"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
