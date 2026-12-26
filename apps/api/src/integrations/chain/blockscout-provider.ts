// ERC-20 holdings from the chain index (Blockscout): the fallback when no
// CoinGecko Pro key is set, so a token row still exists (amount only, no USD).
// It is not a wallet history source — trades and transfers come from CoinGecko
// Onchain only, and this class implements holdings alone.
//
// Hosts: the public per-chain instances need no key. Setting BLOCKSCOUT_API_KEY
// switches to the unified host, which covers the same chains without the bot
// challenge. A failed read is an empty list, never an error.
import type { ProviderNft, NftProvider, ProviderToken, TokenProvider } from "./token-provider";

const PUBLIC_HOSTS: Record<string, string> = {
  "1": "https://eth.blockscout.com",
  "8453": "https://base.blockscout.com",
  "42161": "https://arbitrum.blockscout.com",
};
/** Chains with a Blockscout instance; the DTO validates against this list. */
export const BLOCKSCOUT_CHAINS = Object.keys(PUBLIC_HOSTS);
/** Unified host, per-chain path: `/{chainId}/api/v2/...`. */
const UNIFIED_HOST = "https://api.blockscout.com";

interface Item {
  value?: string | null;
  token?: {
    address_hash?: string | null;
    symbol?: string | null;
    name?: string | null;
    decimals?: string | null;
    type?: string | null;
    icon_url?: string | null;
  } | null;
}

interface NftRaw {
  id?: string | number | null;
  token?: {
    address_hash?: string | null;
    symbol?: string | null;
    name?: string | null;
    type?: string | null;
    icon_url?: string | null;
  } | null;
  token_instance?: {
    id?: string | number | null;
    image_url?: string | null;
    metadata?: { name?: unknown; image?: unknown } | null;
  } | null;
}

function nftImage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (/^https?:\/\//i.test(v)) return v.slice(0, 512);
  if (/^ipfs:\/\//i.test(v)) {
    return `https://ipfs.io/ipfs/${v.replace(/^ipfs:\/\//i, "").replace(/^ipfs\//i, "")}`.slice(0, 512);
  }
  if (/^ar:\/\//i.test(v)) return `https://arweave.net/${v.replace(/^ar:\/\//i, "")}`.slice(0, 512);
  return null;
}

export class BlockscoutTokens implements TokenProvider, NftProvider {
  readonly chains = BLOCKSCOUT_CHAINS;
  constructor(private readonly apiKey?: string) {}

  private base(chain: string): string | null {
    if (this.apiKey) return `${UNIFIED_HOST}/${chain}/api/v2`;
    const host = PUBLIC_HOSTS[chain];
    return host ? `${host}/api/v2` : null;
  }

  /** ERC-20 balances, newest holdings first page only (a wallet's token list). */
  async tokens(address: string, chain: string): Promise<ProviderToken[]> {
    const base = this.base(chain);
    if (!base) return [];
    const who = address.toLowerCase();
    const res = await fetch(`${base}/addresses/${encodeURIComponent(who)}/token-balances`, {
      signal: AbortSignal.timeout(8000),
      headers: { accept: "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
    });
    if (!res.ok) throw new Error(`Blockscout HTTP ${res.status}`);
    // This collection answers with a bare array (the paged ones use `items`).
    const json = await res.json();
    const items: Item[] = Array.isArray(json) ? json : [];
    const rows: ProviderToken[] = [];
    for (const item of items) {
      const token = item.token;
      if (!token || (token.type && token.type !== "ERC-20")) continue;
      const contract = token.address_hash?.toLowerCase() ?? null;
      const amount = item.value && /^[0-9]+$/.test(item.value) ? BigInt(item.value) : 0n;
      // An undecoded token has no scale: its base units would print a wrong
      // amount, so the row is dropped instead of assuming 18 decimals.
      const decimals = typeof token.decimals === "string" && token.decimals !== "" ? Number(token.decimals) : NaN;
      if (!contract || amount <= 0n || !Number.isFinite(decimals)) continue;
      rows.push({
        token: contract,
        symbol: token.symbol ?? null,
        name: token.name ?? null,
        decimals,
        amount: amount.toString(),
        // The chain index has no price feed; something else may price the row.
        priceUsd: null,
        image: token.icon_url ?? null,
        liquidityUsd: null,
        volumeUsd24h: null,
        marketCapUsd: null,
        verified: false,
        // Not an index this app can read a market from: absence proves nothing.
        marketIndexed: false,
      });
    }
    return rows;
  }

  /** ERC-721 / ERC-1155 holdings, first page of the chain index. */
  async nfts(address: string, chain: string): Promise<ProviderNft[]> {
    const base = this.base(chain);
    if (!base) return [];
    const who = address.toLowerCase();
    const res = await fetch(`${base}/addresses/${encodeURIComponent(who)}/nft`, {
      signal: AbortSignal.timeout(15_000),
      headers: { accept: "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
    });
    if (!res.ok) throw new Error(`Blockscout HTTP ${res.status}`);
    const json = await res.json();
    const items: NftRaw[] = Array.isArray(json) ? json : Array.isArray(json?.items) ? json.items : [];
    const seen = new Set<string>();
    const out: ProviderNft[] = [];
    for (const raw of items) {
      const token = raw.token;
      const contract = token?.address_hash?.toLowerCase() ?? "";
      if (!/^0x[0-9a-f]{40}$/.test(contract)) continue;
      if (!/^ERC-(721|1155)$/i.test(token?.type ?? "")) continue;
      const tokenId = String(raw.id ?? raw.token_instance?.id ?? "").trim();
      if (!tokenId) continue;
      const key = `${contract}:${tokenId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const meta = raw.token_instance?.metadata;
      const metaName = typeof meta?.name === "string" ? meta.name.trim().slice(0, 128) : "";
      const collection = typeof token?.name === "string" ? token.name.trim().slice(0, 128) || null : null;
      const image = nftImage(raw.token_instance?.image_url) ?? nftImage(meta?.image) ?? nftImage(token?.icon_url);
      out.push({
        contract,
        tokenId,
        name: metaName || (collection ? `${collection} #${tokenId}` : null),
        image,
        collection,
        symbol: token?.symbol ?? null,
        type: /^ERC-1155$/i.test(token?.type ?? "") ? "ERC-1155" : "ERC-721",
      });
    }
    return out;
  }
}
