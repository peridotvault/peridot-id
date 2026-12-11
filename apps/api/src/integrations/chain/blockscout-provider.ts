// Plain EVM transfers (native + ERC-20) for one wallet, from Blockscout.
//
// The trade feed only knows DEX swaps, so a deposit from an exchange or another
// wallet never appeared. A transfer is not a trade: it is the "received"/
// "sent" row, and it is read from the chain index, never invented.
//
// Hosts: the public per-chain instances need no key. They sit behind a bot
// challenge on some networks, so a failed read is an empty list, never an
// error. Setting BLOCKSCOUT_API_KEY switches to the unified host, which covers
// the same chains without the challenge.
import type { ProviderToken, TokenProvider } from "./token-provider";

export interface ProviderTransfer {
  id: string;
  /** Registry chain reference ("8453"), never a host name. */
  chain: string;
  txHash: string;
  /** ISO timestamp from the chain. */
  at: string;
  direction: "in" | "out";
  /** ERC-20 contract, lowercase; null when the chain's own gas coin moved. */
  token: string | null;
  /** Token symbol from the index; null for the gas coin (the app owns that label). */
  symbol: string | null;
  /** Base units, as the chain reports them. */
  amount: string;
  decimals: number;
  /** The other side of the transfer (sender for "in", recipient for "out"). */
  counterparty: string;
}
/** One page of normalized movements, newest first. */
export interface TransferPage {
  rows: ProviderTransfer[];
  /** False when the index has older rows the caller has not read yet. */
  complete: boolean;
}
export const TRANSFER_PROVIDER = Symbol("TRANSFER_PROVIDER");
export interface TransferProvider {
  /**
   * Newest rows, or rows older than `before` (ms epoch) when walking backwards
   * through an address's past.
   */
  transfers(address: string, chain: string, before?: number): Promise<TransferPage>;
  /** Chains this provider can answer for; anything else must not be requested. */
  readonly chains: readonly string[];
}

const PUBLIC_HOSTS: Record<string, string> = {
  "1": "https://eth.blockscout.com",
  "8453": "https://base.blockscout.com",
  "42161": "https://arbitrum.blockscout.com",
};
/** Chains with a Blockscout instance; the DTO validates against this list. */
export const TRANSFER_CHAINS = Object.keys(PUBLIC_HOSTS);
/** Pages per collection per call: a long past is walked over several opens. */
const MAX_PAGES = 4;
/** Unified host, per-chain path: `/{chainId}/api/v2/...`. */
const UNIFIED_HOST = "https://api.blockscout.com";

interface Item {
  hash?: string;
  timestamp?: string | null;
  from?: { hash?: string | null } | null;
  to?: { hash?: string | null } | null;
  value?: string | null;
  status?: string | null;
  result?: string | null;
  transaction_hash?: string | null;
  log_index?: number | null;
  total?: { value?: string | null; decimals?: string | null } | null;
  token?: { address_hash?: string | null; symbol?: string | null; decimals?: string | null; type?: string | null } | null;
}

export class BlockscoutTransfers implements TransferProvider, TokenProvider {
  readonly chains = TRANSFER_CHAINS;
  constructor(private readonly apiKey?: string) {}

  private base(chain: string): string | null {
    if (this.apiKey) return `${UNIFIED_HOST}/${chain}/api/v2`;
    const host = PUBLIC_HOSTS[chain];
    return host ? `${host}/api/v2` : null;
  }

  private async page(url: string): Promise<{ items: Item[]; next: Record<string, unknown> | null }> {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { accept: "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
    });
    if (!res.ok) throw new Error(`Blockscout HTTP ${res.status}`);
    const json = await res.json();
    const items = Array.isArray(json?.items) ? (json.items as Item[]) : [];
    const next = json?.next_page_params && typeof json.next_page_params === "object" ? (json.next_page_params as Record<string, unknown>) : null;
    return { items, next };
  }

  /**
   * Both collections are newest-first, so a walk backwards stops as soon as a
   * page reaches past the caller's oldest known row. Pages per call are capped:
   * a long history is read over several opens instead of one slow request.
   */
  private async walk(url: string, before?: number): Promise<{ items: Item[]; complete: boolean }> {
    const items: Item[] = [];
    let next: Record<string, unknown> | null = null;
    let page = 0;
    for (; page < MAX_PAGES; page++) {
      const current = next ? `${url}?${new URLSearchParams(next as Record<string, string>).toString()}` : url;
      const read = await this.page(current);
      items.push(...read.items);
      next = read.next;
      if (!next) return { items, complete: true };
      if (!before) break;
      const oldest = read.items[read.items.length - 1]?.timestamp;
      if (oldest && Date.parse(oldest) <= before) break;
    }
    return { items, complete: false };
  }

  async transfers(address: string, chain: string, before?: number): Promise<TransferPage> {
    const base = this.base(chain);
    if (!base) return { rows: [], complete: true };
    const who = address.toLowerCase();
    const at = `${base}/addresses/${encodeURIComponent(who)}`;
    // Native value moves and token moves live in different collections.
    const [txs, tokens] = await Promise.all([
      this.walk(`${at}/transactions`, before),
      this.walk(`${at}/token-transfers`, before),
    ]);
    const rows: ProviderTransfer[] = [];
    for (const tx of txs.items) {
      const value = tx.value && /^[0-9]+$/.test(tx.value) ? BigInt(tx.value) : 0n;
      if (value <= 0n || !tx.hash || !tx.timestamp) continue;
      if (tx.status && tx.status !== "ok") continue;
      const from = tx.from?.hash?.toLowerCase() ?? null;
      const to = tx.to?.hash?.toLowerCase() ?? null;
      const direction = to === who ? "in" : from === who ? "out" : null;
      if (!direction) continue;
      rows.push({
        id: `native:${tx.hash}`,
        chain,
        txHash: tx.hash,
        at: tx.timestamp,
        direction,
        token: null,
        symbol: null,
        amount: value.toString(),
        decimals: 18,
        counterparty: (direction === "in" ? from : to) ?? "",
      });
    }
    for (const item of tokens.items) {
      // ERC-20 only: an ERC-721/1155 id is not a coin amount.
      if (item.token?.type && item.token.type !== "ERC-20") continue;
      const hash = item.transaction_hash ?? null;
      const contract = item.token?.address_hash?.toLowerCase() ?? null;
      const amount = item.total?.value && /^[0-9]+$/.test(item.total.value) ? BigInt(item.total.value) : 0n;
      if (!hash || !contract || !item.timestamp || amount <= 0n) continue;
      const from = item.from?.hash?.toLowerCase() ?? null;
      const to = item.to?.hash?.toLowerCase() ?? null;
      const direction = to === who ? "in" : from === who ? "out" : null;
      if (!direction) continue;
      rows.push({
        id: `token:${hash}:${contract}:${item.log_index ?? 0}`,
        chain,
        txHash: hash,
        at: item.timestamp,
        direction,
        token: contract,
        symbol: item.token?.symbol ?? null,
        amount: amount.toString(),
        decimals: Number(item.token?.decimals ?? 18),
        counterparty: (direction === "in" ? from : to) ?? "",
      });
    }
    // Newest first; one trade can also be a transfer, so the screen dedupes.
    return { rows: rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), complete: txs.complete && tokens.complete };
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
    const items = Array.isArray(json) ? (json as Array<Item & { token?: { address_hash?: string | null; symbol?: string | null; name?: string | null; decimals?: string | null; type?: string | null; icon_url?: string | null } | null }>) : [];
    const rows: ProviderToken[] = [];
    for (const item of items) {
      if (item.token?.type && item.token.type !== "ERC-20") continue;
      const contract = item.token?.address_hash?.toLowerCase() ?? null;
      const amount = item.value && /^[0-9]+$/.test(item.value) ? BigInt(item.value) : 0n;
      if (!contract || amount <= 0n) continue;
      rows.push({
        token: contract,
        symbol: item.token?.symbol ?? null,
        name: item.token?.name ?? null,
        decimals: Number(item.token?.decimals ?? 18),
        amount: amount.toString(),
        // The chain index has no price feed; something else may price the row.
        priceUsd: null,
        image: item.token?.icon_url ?? null,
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
}
