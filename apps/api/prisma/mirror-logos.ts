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

const CG_COIN_IDS: Record<string, string> = {
  SOL: "solana",
  WSOL: "wrapped-solana",
  USDC: "usd-coin",
  USDT: "tether",
};

async function coingeckoImage(title: string): Promise<string> {
  const key = (process.env.COINGECKO_DEMO_API_KEY ?? "").trim();
  const headers: Record<string, string> = { accept: "application/json", ...(key ? { "x-cg-demo-api-key": key } : {}) };
  const id = CG_COIN_IDS[title.toUpperCase()];
  if (id) {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(id)}`,
      { signal: AbortSignal.timeout(15_000), headers },
    );
    if (res.ok) {
      const rows = (await res.json()) as { image?: string }[];
      if (Array.isArray(rows) && typeof rows[0]?.image === "string" && rows[0].image) return rows[0].image;
    }
  }
  const res = await fetch(
    `https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(title)}`,
    { signal: AbortSignal.timeout(15_000), headers },
  );
  if (!res.ok) throw new Error(`CoinGecko search HTTP ${res.status}`);
  const body = (await res.json()) as { coins?: { item?: { symbol?: string; large?: string; thumb?: string } }[] };
  const match = (body.coins ?? [])
    .map((c) => c.item)
    .find((item) => item?.symbol?.toUpperCase() === title.toUpperCase());
  const image = match?.large ?? match?.thumb;
  if (!image) throw new Error(`${title}: no CoinGecko image found`);
  return image;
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

  // Registry token logos: mirror CoinGecko images into Wasabi whenever the DB
  // points at a key that is missing from the bucket (or has no logo yet).
  const tokens = await prisma.token.findMany({
    orderBy: { symbol: "asc" },
    select: { id: true, symbol: true, logoKey: true },
  });
  let tokenMirrored = 0;
  for (const token of tokens) {
    if (!dryRun && token.logoKey) {
      const exists = await storage.getLogo(token.logoKey).then(() => true).catch(() => false);
      if (exists) continue;
    }
    if (dryRun) {
      console.log(`token ${token.symbol} (${token.logoKey ?? "no logo"}) <- CoinGecko`);
      continue;
    }
    const url = await coingeckoImage(token.symbol);
    const key = await storage.putTokenLogo(token.symbol, await download(url));
    await prisma.token.update({ where: { id: token.id }, data: { logoKey: key } });
    tokenMirrored++;
    console.log(`token ${token.symbol} -> ${key}`);
  }

  console.log(
    `\n${chains.length} chain logo(s) + ${NATIVE_MARKS.length} native mark(s) + ${tokenMirrored} registry token logo(s) ${dryRun ? "listed" : "mirrored"}`,
  );
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
