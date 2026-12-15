// Seed Insight Asset Classification — Research v1.
// Loads class research windows from prisma/asset-classification-v1.json and
// scrapes CoinGecko public markets for many assets (top coins + tokenized
// stock/ETF categories + CMC20), classifying each into the wallet's classes.
// Run: `pnpm --filter @peridotvault/pid-api db:seed:classification`
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";
import path from "node:path";

const prisma = new PrismaClient();
const CG = "https://api.coingecko.com/api/v3";
const UA = { "User-Agent": "PeridotID-ResearchSeeder/1.0" };
const PAGES = 4; // up to 1000 top coins

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(url: string): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
    if (res.ok) return (await res.json()) as T;
    if (res.status === 429 || res.status >= 500) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    throw new Error(`CoinGecko HTTP ${res.status} for ${url}`);
  }
  throw new Error(`CoinGecko retries exhausted for ${url}`);
}

const RESERVE_STABLES = new Set(["USDC", "USDT", "PYUSD", "FDUSD", "TUSD", "USDG", "EURC"]);
const GOLDS = new Set(["XAUT", "PAXG", "KGLD", "XAUM"]);
const CRYPTO_ETFS = new Set(["CMC20"]);
const BROAD_ETFS = new Set(["SPYX", "QQQX", "VTIX", "IVVX", "VOOX", "VOO", "SPY", "QQQ", "VTI", "IVV"]);
const LEVERAGED = new Set(["TQQQ", "SQQQ", "UPRO", "SPXU", "SOXL", "SOXS"]);
const STOCK_SYMBOLS = new Set(["AAPLX", "AMZNX", "GOOGLX", "METAX", "MSFTX", "NVDAX", "TSLAX", "COINX", "HOODX", "MSTRX", "CRCLX"]);

function classify(asset: { symbol?: string; name?: string; marketCapUsd?: number | null }): string | null {
  const symbol = (asset.symbol ?? "").toUpperCase();
  const name = (asset.name ?? "").toUpperCase();
  if (LEVERAGED.has(symbol) || /(?:LEVERAGED|INVERSE).*?(?:ETF|FUND)|(?:ETF|FUND).*?(?:LEVERAGED|INVERSE)/.test(name)) return "leveraged";
  if (GOLDS.has(symbol) || /GOLD/.test(name)) return "gold";
  if (RESERVE_STABLES.has(symbol)) return "stable";
  if (CRYPTO_ETFS.has(symbol) || /COINMARKETCAP ?20|CRYPTO (INDEX )?ETF/.test(name)) return "cryptoEtf";
  if (BROAD_ETFS.has(symbol) || /^SPY|^QQQ/.test(symbol) || (/ETF|INDEX FUND/.test(name) && !STOCK_SYMBOLS.has(symbol) && !/XSTOCK|TOKENIZED (STOCK|EQUITY)/.test(name))) return "etf";
  if (STOCK_SYMBOLS.has(symbol) || /XSTOCK|TOKENIZED (STOCK|EQUITY)|\bSHARES\b/.test(name)) return "equityLarge";
  const cap = asset.marketCapUsd;
  if (cap === undefined || cap === null || !Number.isFinite(cap) || cap <= 0) return null;
  if (cap >= 10e9) return "cryptoLarge";
  if (cap >= 1e9) return "cryptoMid";
  if (cap >= 100e6) return "cryptoSmall";
  return "cryptoMicro";
}

interface CgCoin {
  id: string; symbol: string; name: string; image?: string;
  market_cap?: number | null; market_cap_rank?: number | null;
}

async function seedClasses() {
  const file = path.join(__dirname, "asset-classification-v1.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8")) as {
    classes: {
      key: string; label: string; risk: number;
      annualReturn: number | null; volatility: number | null;
      note: string; sources: unknown;
      horizons: {
        years: number; count: number; losses: number; median: number; low: number; high: number;
        worstValue: number; worstStart: string; worstEnd: string;
        bestValue: number; bestStart: string; bestEnd: string;
      }[];
    }[];
  };
  for (const c of json.classes) {
    await prisma.assetClassResearch.upsert({
      where: { key: c.key },
      create: {
        key: c.key, label: c.label, risk: c.risk,
        annualReturn: c.annualReturn, volatility: c.volatility,
        note: c.note, sources: c.sources as object,
      },
      update: {
        label: c.label, risk: c.risk,
        annualReturn: c.annualReturn, volatility: c.volatility,
        note: c.note, sources: c.sources as object,
      },
    });
    for (const h of c.horizons) {
      await prisma.assetClassHorizon.upsert({
        where: { classKey_years: { classKey: c.key, years: h.years } },
        create: { classKey: c.key, ...h },
        update: h,
      });
    }
  }
  return json.classes.length;
}

async function scrapeAssets(): Promise<CgCoin[]> {
  const byId = new Map<string, CgCoin>();
  const add = (list: CgCoin[]) => { for (const c of list) if (c?.id) byId.set(c.id, c); };
  // Fetch CMC20 first so rate limits on later category calls cannot skip it.
  try {
    const list = await getJson<CgCoin[]>(`${CG}/coins/markets?vs_currency=usd&ids=coinmarketcap-20-index-dtf&sparkline=false`);
    add(list);
  } catch { /* optional */ }
  for (let page = 1; page <= PAGES; page++) {
    const list = await getJson<CgCoin[]>(`${CG}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}&sparkline=false`);
    add(list);
    if (list.length < 250) break;
    await sleep(1200);
  }
  for (const category of ["xstocks-ecosystem", "tokenized-stock", "tokenized-exchange-traded-funds-etfs"]) {
    try {
      const list = await getJson<CgCoin[]>(`${CG}/coins/markets?vs_currency=usd&category=${encodeURIComponent(category)}&per_page=250&page=1&sparkline=false`);
      add(list);
    } catch { /* category optional */ }
    await sleep(800);
  }
  try {
    const found = await getJson<{ coins?: { id: string }[] }>(`${CG}/search?query=CMC20`);
    const ids = (found.coins ?? []).map((c) => c.id).slice(0, 5).filter((id) => id !== "coinmarketcap-20-index-dtf");
    if (ids.length) add(await getJson<CgCoin[]>(`${CG}/coins/markets?vs_currency=usd&ids=${ids.map(encodeURIComponent).join(",")}&sparkline=false`));
  } catch { /* optional */ }
  return [...byId.values()];
}

async function main() {
  const classCount = await seedClasses();
  const assets = await scrapeAssets();
  const keys: string[] = [];
  const counts: Record<string, number> = {};
  for (const a of assets) {
    const assetKey = `cg:${a.id}`;
    keys.push(assetKey);
    const classKey = classify({ symbol: a.symbol, name: a.name, marketCapUsd: a.market_cap });
    counts[classKey ?? "unclassified"] = (counts[classKey ?? "unclassified"] ?? 0) + 1;
    const data = {
      symbol: (a.symbol ?? "").toUpperCase(),
      name: a.name ?? a.symbol ?? a.id,
      classKey,
      imageUrl: a.image ?? null,
      marketCapUsd: typeof a.market_cap === "number" ? a.market_cap : null,
      rank: typeof a.market_cap_rank === "number" ? a.market_cap_rank : null,
      source: "coingecko",
    };
    await prisma.assetClassification.upsert({
      where: { assetKey },
      create: { assetKey, ...data },
      update: data,
    });
  }
  await prisma.assetClassification.deleteMany({ where: { source: "coingecko", assetKey: { notIn: keys } } });
  console.log(JSON.stringify({ classes: classCount, assets: assets.length, counts }, null, 2));
}

main().finally(() => prisma.$disconnect());
