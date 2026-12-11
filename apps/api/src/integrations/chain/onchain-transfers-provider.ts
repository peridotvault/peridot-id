// Plain token transfers (received / sent) for one wallet, from CoinGecko Onchain.
//
// The trade feed only knows DEX swaps, so a deposit from an exchange or another
// wallet never appeared in it. These rows are the "in"/"out" movements, and the
// onchain index answers them on every network it prices — including BSC. The
// gas coin moving on its own is not a token transfer and never appears here.
//
// The endpoint only answers an explicit window (max 30 days; without one, the
// last 7 days), so a wallet whose last movement was months ago would read as
// empty forever. The shared walk probes 30-day windows newest first, and the
// caller's `before` (its oldest stored row) keeps it moving backwards across
// opens. This is the only transfer provider: Blockscout is never history.
import { newestActiveWindow, PRO_HOST, WINDOW_STEP_MS } from "../market/market-provider";
import { ONCHAIN_WALLET_CHAINS } from "./onchain-tokens-provider";
import { tradeNetwork } from "../market/coingecko-provider";

/** One movement of one token, as the index reports it. */
export interface ProviderTransfer {
  id: string;
  /** Registry chain reference ("8453"), never a host name. */
  chain: string;
  txHash: string;
  /** ISO timestamp from the chain. */
  at: string;
  direction: "in" | "out";
  /** ERC-20 / SPL contract, lowercase. */
  token: string;
  /** Token symbol from the index; undecoded rows are dropped, never labelled. */
  symbol: string;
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

/** 50 rows a page; a busy window spills into a second page, the rest waits. */
const PER_PAGE = 50;
const MAX_PAGES = 2;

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
  const symbol = text(a?.symbol);
  const side = a?.direction;
  const direction = side === "in" || side === "out" ? side : null;
  const raw = text(a?.amount_raw);
  const decimals = typeof a?.decimals === "number" ? a.decimals : null;
  // An undecoded token has no symbol or decimals: its base units would print a
  // wrong figure with a guessed scale, so the row is left out instead.
  if (!id || !hash || !at || !token || !symbol || !direction || !raw || !/^[0-9]+$/.test(raw) || decimals === null) return [];
  return [{
    id,
    chain,
    txHash: hash,
    at,
    direction,
    token,
    symbol,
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

  async transfers(address: string, chain: string, before?: number): Promise<TransferPage> {
    const network = tradeNetwork(chain);
    if (!network) return { rows: [], complete: true };
    const ceiling = before && before > 0 ? before : Date.now();
    const end = await newestActiveWindow(async (windowEnd) => {
      const probe = await this.read(this.url(network, address, windowEnd - WINDOW_STEP_MS, windowEnd, 1));
      return probe.rows.length > 0;
    }, ceiling);
    // Two years without a movement: nothing older is worth walking for.
    if (end === null) return { rows: [], complete: true };
    const rows: ProviderTransfer[] = [];
    let cursor: string | null = null;
    let found = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const read = await this.read(this.url(network, address, end - WINDOW_STEP_MS, end, PER_PAGE, cursor));
      found += read.rows.length;
      for (const row of read.rows) rows.push(...normalize(row, chain));
      cursor = read.cursor;
      if (!cursor) break;
    }
    // Rows found: the past is not finished, the next open (with `before` set to
    // the oldest row) steps one window further back.
    if (found > 0) return { rows, complete: false };
    return { rows: [], complete: true };
  }
}
