// One transfer feed per chain, assembled from two sources: CoinGecko Onchain
// knows token movements on every network it prices, Blockscout is the only
// source for the gas coin moving and the fallback for everything else. Rows are
// merged by what moved (tx + token + side + amount), not by provider id, so a
// movement both sources report is listed once.
import type { ProviderTransfer, TransferPage, TransferProvider } from "./blockscout-provider";

/** Chains the wired feeds answer for (CoinGecko Onchain ∪ the chain index). */
export const WALLET_TRANSFER_CHAINS = ["1", "56", "8453", "42161"] as const;

const EMPTY: TransferPage = { rows: [], complete: true };

/** Dedupe key is the movement itself, and it doubles as the row id the wallet
 *  stores — so a row kept from one source is never re-added by the other. */
export function mergeTransfers(primary: ProviderTransfer[], secondary: ProviderTransfer[]): ProviderTransfer[] {
  const seen = new Map<string, ProviderTransfer>();
  for (const row of [...primary, ...secondary]) {
    const key = `${row.txHash}:${row.token ?? "native"}:${row.direction}:${row.amount}`;
    if (!seen.has(key)) seen.set(key, { ...row, id: key });
  }
  return [...seen.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export class WalletTransfers implements TransferProvider {
  readonly chains: string[];
  constructor(
    private readonly primary: TransferProvider,
    private readonly secondary: TransferProvider,
  ) {
    this.chains = [...new Set([...primary.chains, ...secondary.chains])];
  }

  async transfers(address: string, chain: string, before?: number): Promise<TransferPage> {
    const read = (provider: TransferProvider) =>
      provider.chains.includes(chain) ? provider.transfers(address, chain, before) : Promise.resolve(EMPTY);
    // A failed half never empties the page: the other source still answers, and
    // only its own coverage decides whether the past is finished.
    const [primary, secondary] = await Promise.all([read(this.primary).catch(() => null), read(this.secondary).catch(() => null)]);
    if (!primary && !secondary) throw new Error("Transfer sources unavailable");
    return {
      rows: mergeTransfers(primary?.rows ?? [], secondary?.rows ?? []),
      complete: (primary?.complete ?? true) && (secondary?.complete ?? true),
    };
  }
}
