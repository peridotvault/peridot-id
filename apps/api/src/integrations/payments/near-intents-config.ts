// Server-side configuration for the NEAR Intents (1Click) payment provider.
// Every credential/allowlist/bound is operator-configured and fails closed;
// nothing here is derived from caller input.
export const NEAR_INTENTS_PROVIDER_NAME = "near_intents";
// Also the privacy-disclosure version stamp (frozen into each quote snapshot):
// bump it whenever the provider's disclosure semantics or wording change.
export const NEAR_INTENTS_PROVIDER_VERSION = "1.0.0";
export const DEFAULT_NEAR_INTENTS_API_BASE = "https://1click.chaindefuser.com";

/** Canonical PID asset id → 1Click provider asset id (token list 2026-12-20). */
export const DEFAULT_NEAR_INTENTS_ASSET_MAP: Readonly<Record<string, string>> = {
  // BNB Chain (eip155:56), API `bsc`.
  "eip155:56/slip44:60": "nep141:bnb.omdep.near",
  "eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d":
    "nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near",
  "eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955":
    "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
  // Base (eip155:8453), USDC 6 decimals.
  "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913":
    "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near",
};

export const NEAR_INTENTS_MAX_QUOTE_TTL_MS = 15 * 60_000;

export const NEAR_INTENTS_ENV_KEYS = {
  provider: "PID_PAYMENT_PROVIDER",
  apiBase: "NEAR_INTENTS_API_BASE",
  apiKey: "NEAR_INTENTS_API_KEY",
  jwt: "NEAR_INTENTS_JWT",
  assetMap: "NEAR_INTENTS_ASSET_MAP",
  assets: "NEAR_INTENTS_ASSETS",
  chains: "NEAR_INTENTS_CHAINS",
  privacyModes: "NEAR_INTENTS_PRIVACY_MODES",
  minAmount: "NEAR_INTENTS_MIN_AMOUNT",
  maxAmount: "NEAR_INTENTS_MAX_AMOUNT",
  quoteTtlMs: "NEAR_INTENTS_QUOTE_TTL_MS",
  slippageBps: "NEAR_INTENTS_SLIPPAGE_BPS",
  timeoutMs: "NEAR_INTENTS_TIMEOUT_MS",
  maxRetries: "NEAR_INTENTS_MAX_RETRIES",
  maxResponseBytes: "NEAR_INTENTS_MAX_RESPONSE_BYTES",
} as const;

export interface NearIntentsConfig {
  apiBase: string;
  apiKey: string | null;
  jwt: string | null;
  assetMap: Record<string, string>;
  assets: string[];
  chains: string[];
  privacyModes: string[];
  minAmount: string;
  maxAmount: string;
  quoteTtlMs: number;
  slippageBps: number;
  timeoutMs: number;
  maxRetries: number;
  retryBackoffMs: number;
  maxResponseBytes: number;
}

export const CANONICAL_CHAIN_RE = /^(eip155|solana):[A-Za-z0-9._-]{1,64}$/;
export const CANONICAL_ASSET_RE =
  /^(eip155|solana):([A-Za-z0-9._-]{1,64})\/([A-Za-z0-9:._-]{1,128})$/;
const PROVIDER_ASSET_RE = /^(nep141|nep245):[A-Za-z0-9._-]{1,200}$/;
const DIGITS_RE = /^\d{1,30}$/;
const PRIVACY_MODES = ["public", "basic", "advanced"] as const;

export type SettingReader = (key: string) => string | undefined;

function readString(setting: SettingReader, key: string): string | undefined {
  const raw = setting(key);
  if (raw === undefined || raw === null) return undefined;
  const value = String(raw).trim();
  return value === "" ? undefined : value;
}

function readInt(
  setting: SettingReader,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readString(setting, key);
  if (raw === undefined) return fallback;
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function normalizeCanonicalChain(value: string): string | null {
  const raw = value.trim();
  const match = /^(eip155|solana):([A-Za-z0-9._-]{1,64})$/.exec(raw);
  if (!match) return null;
  return `${match[1].toLowerCase()}:${match[2]}`;
}

export function normalizeCanonicalAsset(value: string): string | null {
  const raw = value.trim();
  const match = CANONICAL_ASSET_RE.exec(raw);
  if (!match) return null;
  const ns = match[1].toLowerCase();
  const assetPart = ns === "eip155" ? match[3].toLowerCase() : match[3];
  return `${ns}:${match[2]}/${assetPart}`;
}

function commaList(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  const items = raw
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  if (items.length === 0) throw new Error("Allowlist env value must not be empty");
  return Array.from(new Set(items));
}

function parseAssetMap(raw: string | undefined): Record<string, string> {
  const merged: Record<string, string> = { ...DEFAULT_NEAR_INTENTS_ASSET_MAP };
  if (raw === undefined) return merged;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      "NEAR_INTENTS_ASSET_MAP must be a JSON object mapping canonical asset ids to 1Click asset ids",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      "NEAR_INTENTS_ASSET_MAP must be a JSON object mapping canonical asset ids to 1Click asset ids",
    );
  }
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const canonical = normalizeCanonicalAsset(key);
    if (!canonical) {
      throw new Error(`NEAR_INTENTS_ASSET_MAP has an invalid canonical asset id: ${key}`);
    }
    if (typeof value !== "string" || !PROVIDER_ASSET_RE.test(value.trim())) {
      throw new Error(`NEAR_INTENTS_ASSET_MAP has an invalid 1Click asset id for ${canonical}`);
    }
    merged[canonical] = value.trim();
  }
  return merged;
}

function parseApiBase(raw: string | undefined): string {
  const value = raw ?? DEFAULT_NEAR_INTENTS_API_BASE;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("NEAR_INTENTS_API_BASE must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("NEAR_INTENTS_API_BASE must be an HTTPS URL without credentials or query");
  }
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

function parseCredential(raw: string | undefined, key: string): string | null {
  if (raw === undefined) return null;
  if (!/^[\x21-\x7e]+$/.test(raw)) {
    throw new Error(`${key} contains invalid characters`);
  }
  return raw;
}

function parseAmount(raw: string | undefined, key: string, fallback: string): string {
  const value = raw ?? fallback;
  if (!DIGITS_RE.test(value) || BigInt(value) <= 0n) {
    throw new Error(`${key} must be a positive base-unit integer string`);
  }
  return BigInt(value).toString();
}

export function readNearIntentsConfig(setting: SettingReader): NearIntentsConfig {
  const apiKey = parseCredential(readString(setting, NEAR_INTENTS_ENV_KEYS.apiKey), NEAR_INTENTS_ENV_KEYS.apiKey);
  const jwt = parseCredential(readString(setting, NEAR_INTENTS_ENV_KEYS.jwt), NEAR_INTENTS_ENV_KEYS.jwt);
  if (!apiKey && !jwt) {
    throw new Error(
      "NEAR_INTENTS_API_KEY or NEAR_INTENTS_JWT is required when PID_PAYMENT_PROVIDER=near_intents",
    );
  }
  const apiBase = parseApiBase(readString(setting, NEAR_INTENTS_ENV_KEYS.apiBase));
  const assetMap = parseAssetMap(readString(setting, NEAR_INTENTS_ENV_KEYS.assetMap));

  const configuredAssets = commaList(readString(setting, NEAR_INTENTS_ENV_KEYS.assets));
  const assets: string[] = [];
  for (const item of configuredAssets ?? Object.keys(assetMap)) {
    const canonical = normalizeCanonicalAsset(item);
    if (!canonical || !assetMap[canonical]) {
      throw new Error(`NEAR_INTENTS_ASSETS references an unconfigured asset: ${item}`);
    }
    if (!assets.includes(canonical)) assets.push(canonical);
  }
  if (assets.length === 0) throw new Error("No NEAR Intents assets are configured");

  const configuredChains = commaList(readString(setting, NEAR_INTENTS_ENV_KEYS.chains));
  const chains: string[] = [];
  for (const item of configuredChains ?? Array.from(new Set(assets.map((a) => a.split("/")[0])))) {
    const canonical = normalizeCanonicalChain(item);
    if (!canonical) throw new Error(`NEAR_INTENTS_CHAINS has an invalid CAIP-2 chain: ${item}`);
    if (!chains.includes(canonical)) chains.push(canonical);
  }
  if (chains.length === 0) throw new Error("No NEAR Intents chains are configured");

  const configuredPrivacy = commaList(readString(setting, NEAR_INTENTS_ENV_KEYS.privacyModes));
  const privacyModes: string[] = [];
  for (const item of configuredPrivacy ?? ["basic"]) {
    if (!(PRIVACY_MODES as readonly string[]).includes(item)) {
      throw new Error("NEAR_INTENTS_PRIVACY_MODES accepts only public, basic, advanced");
    }
    if (!privacyModes.includes(item)) privacyModes.push(item);
  }

  const minAmount = parseAmount(readString(setting, NEAR_INTENTS_ENV_KEYS.minAmount), NEAR_INTENTS_ENV_KEYS.minAmount, "1");
  const maxAmount = parseAmount(
    readString(setting, NEAR_INTENTS_ENV_KEYS.maxAmount),
    NEAR_INTENTS_ENV_KEYS.maxAmount,
    "1000000000000000000000000",
  );
  if (BigInt(minAmount) > BigInt(maxAmount)) {
    throw new Error("NEAR_INTENTS_MIN_AMOUNT must not exceed NEAR_INTENTS_MAX_AMOUNT");
  }

  const quoteTtlMs = readInt(
    setting,
    NEAR_INTENTS_ENV_KEYS.quoteTtlMs,
    5 * 60_000,
    1_000,
    NEAR_INTENTS_MAX_QUOTE_TTL_MS,
  );
  const slippageBps = readInt(setting, NEAR_INTENTS_ENV_KEYS.slippageBps, 100, 0, 1_000);
  const timeoutMs = readInt(setting, NEAR_INTENTS_ENV_KEYS.timeoutMs, 8_000, 500, 30_000);
  const maxRetries = readInt(setting, NEAR_INTENTS_ENV_KEYS.maxRetries, 1, 0, 3);
  const maxResponseBytes = readInt(
    setting,
    NEAR_INTENTS_ENV_KEYS.maxResponseBytes,
    65_536,
    1_024,
    1_048_576,
  );

  return {
    apiBase,
    apiKey,
    jwt,
    assetMap,
    assets,
    chains,
    privacyModes,
    minAmount,
    maxAmount,
    quoteTtlMs,
    slippageBps,
    timeoutMs,
    maxRetries,
    retryBackoffMs: 200,
    maxResponseBytes,
  };
}
