// One coin's History feed: Solana receipts and the EVM index rows, projected
// into the slots a row and its drawer paint. Both History screens read this — a
// second copy of the projection would drift.
import type { Coin } from "./coins.ts";
import { SOL_IMAGE, shortMint } from "./coins.ts";
import { EVM_EXPLORERS, coinIdLabel, type CoinTrade, type CoinTransfer } from "./activity.ts";
import { CHAIN_NAMES, NATIVE_IMAGES } from "./evmAssets.ts";
import type { transfersOf } from "./purchases.ts";
import { formatFixed } from "../../../shared/data/currency.ts";
import { solanaExplorerTxUrl } from "../../../shared/data/networkMode.ts";

/** One History movement, already split into the slots a row and its drawer paint. */
export type HistoryLine = {
  id: string;
  at: number;
  incoming: boolean;
  /** What the CoinGecko feed called it: "Trade" or "Transfer". */
  kind: "Trade" | "Transfer";
  /** Chain it happened on ("Solana", "BNB Chain"). */
  network: string;
  /** Token amount with its symbol ("1.5 SOL"). */
  amount: string;
  /** Row and drawer headline: "To 0xsS…PU9h", "From 5tzF…uAai9", "SOL → USDC". */
  title: string;
  /** Drawer details block: what moved, and the DEX that settled a trade. */
  details: { label: string; value: string; symbol?: string; image?: string }[];
  /** Block-explorer link; null when the chain has none or the hash is missing. */
  explorer: { label: string; url: string } | null;
};

/** One side of a movement, as the drawer prints it. */
type Leg = { amount: string; symbol: string; image?: string };

const legValue = (leg: Leg) => `${leg.amount} ${leg.symbol}`;

/** Solana leg: the gas coin by ticker (with its mark), any other mint shortened. */
function solanaLeg(asset: string, amount: string): Leg {
  return asset === "SOL" ? { amount, symbol: "SOL", image: SOL_IMAGE } : { amount, symbol: shortMint(asset) };
}

/** Counterparty as the headline ("To 0x5bab…6000"). */
const shortAddr = (v: string) => (v.length > 20 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v);

/** "uniswap_v3" → "Uniswap V3": the index's DEX id as a name. */
const dexLabel = (dex: string) => dex.replace(/_/g, " ").replace(/(^|\s)\w/g, (c) => c.toUpperCase());

function transferTitle(incoming: boolean, counterparty: string | null | undefined, side: string): string {
  return counterparty ? `${incoming ? "From" : "To"} ${shortAddr(counterparty)}` : side;
}

/** One Solana movement: a paired leg is a trade, a lone leg a transfer. */
function historyLine(t: ReturnType<typeof transfersOf>[number], coin: Coin): HistoryLine {
  const incoming = t.direction === "in";
  const own: Leg = {
    amount: formatFixed(Number(t.amount) / 10 ** coin.decimals, 4),
    symbol: coin.symbol,
    image: coin.image,
  };
  const side = t.trade === null ? (incoming ? "Received" : "Sent") : incoming ? "Buy" : "Sell";
  const details: HistoryLine["details"] = [];
  let title = transferTitle(incoming, t.tx.counterparty, side);
  if (t.trade !== null) {
    // The paired leg is the counter side of the same transaction: what was paid
    // for the token on a buy, what was received for it on a sell.
    const counter = solanaLeg(t.trade.asset, formatFixed(Number(t.trade.amount) / 10 ** t.trade.decimals, 4));
    const paid = incoming ? counter : own;
    const received = incoming ? own : counter;
    title = `${paid.symbol} → ${received.symbol}`;
    details.push(
      { label: "Paid", value: legValue(paid), symbol: paid.symbol, image: paid.image },
      { label: "Received", value: legValue(received), symbol: received.symbol, image: received.image },
    );
  } else {
    details.push({ label: incoming ? "Received" : "Sent", value: legValue(own), symbol: own.symbol, image: own.image });
  }
  return {
    id: t.id,
    at: t.at,
    incoming,
    kind: t.trade === null ? "Transfer" : "Trade",
    network: t.tx.chain,
    amount: legValue(own),
    title,
    details,
    explorer:
      t.tx.txHash === null
        ? null
        : { label: "View on Solana Explorer", url: solanaExplorerTxUrl(t.tx.txHash, t.tx.network) },
  };
}

/** One EVM trade line: the pair, both legs, the DEX when the index named it, explorer. */
function evmTradeLine(t: CoinTrade, coin: Coin): HistoryLine {
  const own: Leg = { amount: formatFixed(Number(t.amount), 4), symbol: coin.symbol, image: coin.image };
  const counter: Leg = {
    amount: formatFixed(Number(t.counterAmount), 4),
    symbol: coinIdLabel(t.counterAsset, coin.symbol),
    image: NATIVE_IMAGES[t.counterAsset],
  };
  const incoming = t.side === "buy";
  const paid = incoming ? counter : own;
  const received = incoming ? own : counter;
  return {
    id: t.id,
    at: t.at,
    incoming,
    kind: "Trade",
    network: CHAIN_NAMES[t.chain] ?? t.chain,
    amount: legValue(own),
    title: `${paid.symbol} → ${received.symbol}`,
    details: [
      // Rows saved before the index reported the pool have no `dex`.
      ...(t.dex ? [{ label: "Provider", value: dexLabel(t.dex) }] : []),
      { label: "Paid", value: legValue(paid), symbol: paid.symbol, image: paid.image },
      { label: "Received", value: legValue(received), symbol: received.symbol, image: received.image },
    ],
    explorer: evmExplorer(t.chain, t.txHash),
  };
}

/** One EVM transfer line (deposit or withdrawal, no paired leg). */
function evmTransferLine(t: CoinTransfer, symbol: string, image?: string): HistoryLine {
  const incoming = t.direction === "in";
  const own: Leg = { amount: formatFixed(Number(t.amount), 4), symbol, image };
  const side = incoming ? "Received" : "Sent";
  return {
    id: t.id,
    at: t.at,
    incoming,
    kind: "Transfer",
    network: CHAIN_NAMES[t.chain] ?? t.chain,
    amount: legValue(own),
    title: transferTitle(incoming, t.counterparty, side),
    details: [{ label: side, value: legValue(own), symbol, image }],
    explorer: evmExplorer(t.chain, t.txHash),
  };
}

function evmExplorer(chain: string, txHash: string): HistoryLine["explorer"] {
  const meta = EVM_EXPLORERS[chain];
  return meta === undefined ? null : { label: `View on ${meta.explorer}`, url: `${meta.txUrl}${txHash}` };
}

/**
 * One feed per token: Solana transfers and EVM activity, newest first. An EVM
 * swap also moves the token, so a transfer already shown as a trade is dropped.
 */
export function historyLines(
  coin: Coin,
  transfers: ReturnType<typeof transfersOf>,
  evmTrades: CoinTrade[],
  evmTransfers: CoinTransfer[],
): HistoryLine[] {
  const traded = new Set(evmTrades.map((t) => t.txHash));
  return [
    ...transfers.map((t) => historyLine(t, coin)),
    ...evmTrades.map((t) => evmTradeLine(t, coin)),
    ...evmTransfers.filter((t) => !traded.has(t.txHash)).map((t) => evmTransferLine(t, coin.symbol, coin.image)),
  ].sort((a, b) => b.at - a.at);
}
