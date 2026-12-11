// Plain token transfers (received / sent) for one wallet, from CoinGecko Onchain.
//
// The trade feed only knows DEX swaps, so a deposit from an exchange or another
// wallet never appeared in it. These rows are the "in"/"out" movements, and the
// onchain index answers them on every network it prices — including BSC.
//
// The endpoint only answers an explicit window (max 30 days; without one, the
// last 7 days), so a wallet whose last movement was months ago would read as
// empty forever. A step walks back one 30-day window at a time until it finds
// movement, and the caller's `before` (its oldest stored row) keeps the walk
// moving backwards across opens.
import type { ProviderTransfer, TransferPage, TransferProvider } from "./blockscout-provider";
import { ONCHAIN_WALLET_CHAINS } from "./onchain-tokens-provider";
import { tradeNetwork } from "../market/coingecko-provider";

const PRO_HOST = "https://pro-api.coingecko.com/api/v3";
/** 50 rows a page; a busy window spills into a second page, the rest waits. */
const PER_PAGE = 50;
const MAX_PAGES = 2;
/** The endpoint rejects a window wider than 30 days. */
const STEP_MS = 30 * 86_400_000;
/** Windows a call is willing to walk before calling the past empty (2 years). */
const LOOKBACK = 24;
/** Windows probed at once: a dormant wallet must not cost 24 round-trips. */
const BATCH = 6;

interface Row {
  id?: string;
  attributes?: {
    block_timestamp?: string;
    tx_hash?: string;
    direction?: string;
    token_address?: string;
    amount_raw?: string;
    decimals?: number | null;
    symbol?: string | null;
    from_address?: string | null;
    to_address?: string | null;
  };
}

const text = (v: unknown): string | null => typeof v === "string" && v !== "" ? v : null;

/** One upstream row → one movement; anything not decodable is dropped, never guessed. */
function normalize(row: Row, chain: string): ProviderTransfer[] {
  const a = row.attributes;
  const id = text(row.id);
  const hash = text(a?.tx_hash);
  const at = text(a?.block_timestamp);
  const token = text(a?.token_address)?.toLowerCase() ?? null;
  const side = a?.direction;
  const direction = side === "in" || side === "out" ? side : null;
  const raw = text(a?.amount_raw);
  const decimals = typeof a?.decimals === "number" ? a.decimals : null;
  // A token the index could not decode has no decimals: its base units would
  // print a wrong figure, so the row is left out instead of assuming 18.
  if (!id || !hash || !at || !token || !direction || !raw || !/^[0-9]+$/.test(raw) || decimals === null) return [];
  return [{
    id,
    chain,
    txHash: hash,
    at,
    direction,
    token,
    symbol: text(a?.symbol),
    amount: raw,
    decimals,
    counterparty: (direction === "in" ? text(a?.from_address) : text(a?.to_address))?.toLowerCase() ?? "",
  }];
}

export class OnchainTransfers implements TransferProvider {
  readonly chains = ONCHAIN_WALLET_CHAINS;
  constructor(private readonly apiKey: string) {}

  private url(network: string, address: string, from: number, to: number, perPage: number, cursor?: string | null): string {
    const query = new URLSearchParams({
      per_page: String(perPage),
      from: String(Math.max(0, Math.floor(from / 1000))),
      to: String(Math.floor(to / 1000)),
    });
    if (cursor) query.set("cursor", cursor);
    return `${PRO_HOST}/onchain/networks/${network}/wallets/${encodeURIComponent(address.toLowerCase())}/transfers?${query}`;
  }

  private async read(url: string): Promise<{ rows: Row[]; cursor: string | null }> {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { "x-cg-pro-api-key": this.apiKey } });
    if (!res.ok) throw new Error(`Onchain provider HTTP ${res.status}`);
    const json = await res.json();
    return { rows: Array.isArray(json?.data) ? (json.data as Row[]) : [], cursor: text(json?.meta?.next_cursor) };
  }

  /** Newest window (within one batch of steps) that holds any movement. */
  private async newestWindow(network: string, address: string, ceiling: number, offset: number): Promise<number | null> {
    const ends = Array.from(
      { length: Math.min(BATCH, LOOKBACK - offset) },
      (_, k) => ceiling - (offset + k) * STEP_MS,
    );
    const hits = await Promise.all(ends.map(async (end) => {
      const probe = await this.read(this.url(network, address, end - STEP_MS, end, 1));
      return { end, hit: probe.rows.length > 0 };
    }));
    // `ends` is newest first, so the first hit is the newest active window.
    return hits.find((h) => h.hit)?.end ?? null;
  }

  async transfers(address: string, chain: string, before?: number): Promise<TransferPage> {
    const network = tradeNetwork(chain);
    if (!network) return { rows: [], complete: true };
    const ceiling = before && before > 0 ? before : Date.now();
    for (let offset = 0; offset < LOOKBACK; offset += BATCH) {
      const end = await this.newestWindow(network, address, ceiling, offset);
      if (end === null) continue;
      const rows: ProviderTransfer[] = [];
      let cursor: string | null = null;
      let found = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const read = await this.read(this.url(network, address, end - STEP_MS, end, PER_PAGE, cursor));
        found += read.rows.length;
        for (const row of read.rows) rows.push(...normalize(row, chain));
        cursor = read.cursor;
        if (!cursor) break;
      }
      // Rows found: the past is not finished, the next open (with `before` set
      // to the oldest row) steps one window further back.
      if (found > 0) return { rows, complete: false };
    }
    // Two years without a movement: nothing older is worth walking for.
    return { rows: [], complete: true };
  }
}
