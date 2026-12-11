// Plain token transfers (received / sent) for one wallet, from CoinGecko Onchain.
//
// The trade feed only knows DEX swaps, so a deposit from an exchange or another
// wallet never appeared in it. These rows are the "in"/"out" movements, and the
// onchain index answers them on every network it prices — including BSC, which
// has no Blockscout instance here. It does not report the gas coin moving; that
// stays with the chain index (see wallet-transfers.ts).
import type { ProviderTransfer, TransferPage, TransferProvider } from "./blockscout-provider";
import { ONCHAIN_WALLET_CHAINS } from "./onchain-tokens-provider";
import { tradeNetwork } from "../market/coingecko-provider";

const PRO_HOST = "https://pro-api.coingecko.com/api/v3";
/** 50 rows a page; a long past is walked over several opens, like the index path. */
const PER_PAGE = 50;
const MAX_PAGES = 2;
/** One walk-back step. The endpoint rejects a lone `to`, and omitting both
 *  means "last 7 days", so a step is an explicit window ending at the oldest
 *  row the caller already holds. */
const WINDOW_MS = 30 * 86_400_000;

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

  async transfers(address: string, chain: string, before?: number): Promise<TransferPage> {
    const network = tradeNetwork(chain);
    if (!network) return { rows: [], complete: true };
    const rows: ProviderTransfer[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ per_page: String(PER_PAGE) });
      if (cursor) query.set("cursor", cursor);
      // `before` is the oldest row the caller holds; the window ends there and
      // steps a further WINDOW_MS back, so each open fills the past a bit more.
      if (before && before > 0) {
        query.set("to", String(Math.floor(before / 1000)));
        query.set("from", String(Math.max(0, Math.floor((before - WINDOW_MS) / 1000))));
      }
      const res = await fetch(
        `${PRO_HOST}/onchain/networks/${network}/wallets/${encodeURIComponent(address.toLowerCase())}/transfers?${query}`,
        { signal: AbortSignal.timeout(8000), headers: { "x-cg-pro-api-key": this.apiKey } },
      );
      if (!res.ok) throw new Error(`Onchain provider HTTP ${res.status}`);
      const json = await res.json();
      for (const row of Array.isArray(json?.data) ? (json.data as Row[]) : []) rows.push(...normalize(row, chain));
      cursor = text(json?.meta?.next_cursor);
      if (!cursor) {
        // shortcut: a step that found no rows ends the backfill (the endpoint
        // cannot say "nothing older"); with rows, the next open steps one more
        // window back, so a long past fills in over several opens.
        return { rows, complete: rows.length === 0 };
      }
    }
    // Cursor still open after MAX_PAGES: the window has more rows to read.
    return { rows, complete: false };
  }
}
