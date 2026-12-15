CREATE TABLE "asset_class_research" (
  "key" TEXT PRIMARY KEY,
  "label" TEXT NOT NULL,
  "risk" INTEGER NOT NULL,
  "annualReturn" DOUBLE PRECISION,
  "volatility" DOUBLE PRECISION,
  "note" TEXT NOT NULL,
  "sources" JSONB NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE "asset_class_horizons" (
  "id" TEXT PRIMARY KEY,
  "classKey" TEXT NOT NULL,
  "years" INTEGER NOT NULL,
  "count" INTEGER NOT NULL,
  "losses" INTEGER NOT NULL,
  "median" DOUBLE PRECISION NOT NULL,
  "low" DOUBLE PRECISION NOT NULL,
  "high" DOUBLE PRECISION NOT NULL,
  "worstValue" DOUBLE PRECISION NOT NULL,
  "worstStart" TEXT NOT NULL,
  "worstEnd" TEXT NOT NULL,
  "bestValue" DOUBLE PRECISION NOT NULL,
  "bestStart" TEXT NOT NULL,
  "bestEnd" TEXT NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "asset_class_horizons_classKey_fkey" FOREIGN KEY ("classKey") REFERENCES "asset_class_research"("key") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "asset_class_horizons_classKey_years_key" UNIQUE ("classKey", "years")
);

CREATE TABLE "asset_classifications" (
  "id" TEXT PRIMARY KEY,
  "assetKey" TEXT NOT NULL,
  "symbol" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "classKey" TEXT,
  "imageUrl" TEXT,
  "marketCapUsd" DOUBLE PRECISION,
  "rank" INTEGER,
  "source" TEXT NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "asset_classifications_assetKey_key" UNIQUE ("assetKey"),
  CONSTRAINT "asset_classifications_classKey_fkey" FOREIGN KEY ("classKey") REFERENCES "asset_class_research"("key") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "asset_classifications_classKey_idx" ON "asset_classifications"("classKey");
CREATE INDEX "asset_classifications_rank_idx" ON "asset_classifications"("rank");
