// Mirrors third-party logo assets into Wasabi so no chain row or native-coin
// mark hotlinks a CoinGecko CDN (they have moved hosts before). Safe to re-run:
// rows already on our proxy are skipped, and one object per chain/symbol is
// overwritten in place.
//
// Run: `pnpm --filter @peridotvault/pid-api db:mirror-logos -- --dry-run` first
// (no network, no credentials), then without the flag with WASABI_* + API_URL
// set (Infisical `/apps/api` provides both).
import { ConfigService } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { proxyLogoUrl, WasabiStorageService, type UploadFile } from "../src/shared/wasabi-storage";

const prisma = new PrismaClient();
const storage = new WasabiStorageService(new ConfigService());
const dryRun = process.argv.includes("--dry-run");

// Native coin marks the wallet renders before any registry load
// (apps/wallet `feat/chain/utils/evmAssets.ts` + `feat/chain/utils/coins.ts` hardcode
// `public/tokens/<SYMBOL>.png`, so these must stay PNG).
const NATIVE_MARKS: { symbol: string; url: string }[] = [
  { symbol: "SOL", url: "https://coin-images.coingecko.com/coins/images/4128/large/solana.png" },
  { symbol: "ETH", url: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png" },
  { symbol: "BNB", url: "https://coin-images.coingecko.com/coins/images/825/large/bnb-icon2_2x.png" },
  { symbol: "MON", url: "https://coin-images.coingecko.com/coins/images/38927/large/mon.png" },
];

const MAX_BYTES = 512 * 1024;

async function download(url: string): Promise<UploadFile> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const mimetype = (res.headers.get("content-type") ?? "").split(";")[0].trim();
    if (!mimetype.startsWith("image/")) throw new Error(`not an image (${mimetype})`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_BYTES) throw new Error(`larger than ${MAX_BYTES} bytes`);
    return { buffer, mimetype, size: buffer.length, originalname: url.split("/").pop() ?? "logo" };
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  const base = (process.env.API_URL ?? "").trim();
  if (!base && !dryRun) throw new Error("API_URL is required: it is stored as the chain logoUrl");
  if (dryRun) console.log("dry run — nothing uploaded, nothing written\n");

  const chains = await prisma.chain.findMany({
    where: { logoUrl: { contains: "coingecko.com" } },
    select: { id: true, namespace: true, reference: true, logoUrl: true },
    orderBy: [{ namespace: "asc" }, { reference: "asc" }],
  });
  for (const chain of chains) {
    if (dryRun) {
      console.log(`chain ${chain.namespace}:${chain.reference} <- ${chain.logoUrl}`);
      continue;
    }
    const key = await storage.putChainLogo(chain.namespace, chain.reference, await download(chain.logoUrl!));
    await prisma.chain.update({ where: { id: chain.id }, data: { logoUrl: proxyLogoUrl(base, key) } });
    console.log(`chain ${chain.namespace}:${chain.reference} -> ${key}`);
  }

  for (const mark of NATIVE_MARKS) {
    if (dryRun) {
      console.log(`token ${mark.symbol} <- ${mark.url}`);
      continue;
    }
    const file = await download(mark.url);
    if (file.mimetype !== "image/png") {
      throw new Error(`${mark.symbol}: expected image/png, got ${file.mimetype} (the wallet key hardcodes .png)`);
    }
    console.log(`token ${mark.symbol} -> ${await storage.putTokenLogo(mark.symbol, file)}`);
  }

  console.log(`\n${chains.length} chain logo(s) + ${NATIVE_MARKS.length} native mark(s) ${dryRun ? "listed" : "mirrored"}`);
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
