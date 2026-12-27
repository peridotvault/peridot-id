// Read-only portfolio balances for the identity MCP seam (`peridot.get_portfolio`).
//
// Own accounts only: PeridotID smart accounts plus linked Solana/EVM wallets.
// Reads live chain state through the existing wallet/market services, prices
// what the index can price, and never exposes addresses, keys or signing
// material. Unexpected per-chain failures become warnings; nothing here signs.
import { Injectable } from "@nestjs/common";
import { EvmRpc } from "@peridotvault/pid-evm";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import { ACCOUNT_TYPE_LINKED, ACCOUNT_TYPE_SMART, EIP155_NAMESPACE, SOLANA_NAMESPACE } from "../../../../shared/chains";
import { PrismaService } from "../../../../shared/db/prisma.service";
import type { WalletPortfolioPort, WalletPortfolioView } from "../../../../shared/portfolio";
import { FiatLedgerService } from "../fiat/fiat-ledger.service";
import { MarketService } from "../market/market.service";
import { WalletService } from "./wallet.service";

const MAX_ACCOUNTS = 20;
const MAX_TOKENS_PER_ACCOUNT = 20;
const MAX_PRICE_ASSETS = 60;
const SOL_DECIMALS = 9;

type AccountKind = "smart_account" | "linked_wallet";

interface DraftHolding {
  symbol: string | null;
  name: string | null;
  mint?: string;
  contract?: string;
  decimals: number;
  raw: string;
  priceAsset?: string;
  directPriceUsd?: number | null;
}

interface DraftAccount {
  kind: AccountKind;
  namespace: string;
  chain: string;
  native: DraftHolding;
  tokens: DraftHolding[];
  warnings: string[];
}

interface QuoteMeta {
  priceUsd: number | null;
  symbol: string | null;
  name: string | null;
}

function rawIsPositive(raw: string): boolean {
  try {
    return BigInt(raw) > 0n;
  } catch {
    return false;
  }
}

/** Exact base-unit integer string → decimal human string (no floating math). */
export function formatUnits(raw: string, decimals: number): string {
  const digits = /^[0-9]+$/.test(raw) ? raw.replace(/^0+(?=\d)/, "") : "0";
  if (decimals <= 0) return digits;
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, padded.length - decimals);
  const fraction = padded.slice(padded.length - decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function nativePriceAsset(symbol: string): string {
  return `coin:${symbol.toLowerCase()}`;
}

@Injectable()
export class WalletPortfolioService implements WalletPortfolioPort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chains: ChainRegistryService,
    private readonly wallet: WalletService,
    private readonly market: MarketService,
    private readonly fiat: FiatLedgerService,
  ) {}

  async getPortfolio(pid: string): Promise<WalletPortfolioView> {
    const warnings: string[] = [];
    const drafts: DraftAccount[] = [];
    const seen = new Set<string>();
    let truncatedAccounts = 0;

    const addDraft = (key: string, draft: DraftAccount) => {
      if (seen.has(key)) return;
      if (drafts.length >= MAX_ACCOUNTS) {
        truncatedAccounts += 1;
        return;
      }
      seen.add(key);
      drafts.push(draft);
    };

    const fiatPromise = this.fiat
      .balance(pid)
      .then((b) => ({ balanceIdr: b.balanceIdr, currency: b.currency, truncated: b.truncated }))
      .catch(() => {
        warnings.push("Fiat ledger balance unavailable");
        return null;
      });

    const chainRows = await this.prisma.chainAccount.findMany({
      where: {
        pid,
        accountType: { in: [ACCOUNT_TYPE_SMART, ACCOUNT_TYPE_LINKED] },
        chain: { isTestnet: false, isActive: true },
      },
      include: { chain: true },
      orderBy: { createdAt: "asc" },
    });
    const credentials = await this.prisma.identityCredential.findMany({
      where: { pid, provider: { in: [SOLANA_NAMESPACE, EIP155_NAMESPACE] } },
      select: { provider: true, providerUserId: true },
      orderBy: { linkedAt: "asc" },
    });
    const mainnetChains = await this.prisma.chain.findMany({
      where: { isTestnet: false, isActive: true },
      orderBy: { createdAt: "asc" },
    });
    const solanaChain = mainnetChains.find((c) => c.namespace === SOLANA_NAMESPACE);
    const evmChains = mainnetChains.filter((c) => c.namespace === EIP155_NAMESPACE);

    const readSolana = async (
      kind: AccountKind,
      chain: { name: string; reference: string },
      address: string,
      key: string,
    ) => {
      try {
        const assets = await this.wallet.solanaAssets(address, chain.reference);
        const tokens = assets.tokens
          .filter((t) => rawIsPositive(t.amount))
          .map<DraftHolding>((t) => ({
            symbol: null,
            name: null,
            mint: t.mint,
            decimals: t.decimals,
            raw: t.amount,
            priceAsset: `solana:${t.mint}`,
          }));
        addDraft(key, {
          kind,
          namespace: SOLANA_NAMESPACE,
          chain: chain.name,
          native: {
            symbol: "SOL",
            name: "Solana",
            decimals: SOL_DECIMALS,
            raw: BigInt(Math.max(0, Math.trunc(assets.balance))).toString(),
            priceAsset: "coin:sol",
          },
          tokens,
          warnings: assets.tokensIncomplete ? ["Token balances incomplete"] : [],
        });
      } catch {
        warnings.push(`${chain.name}: Solana balances unavailable`);
      }
    };

    const readEvmChain = async (
      kind: AccountKind,
      chain: { name: string; reference: string; nativeSymbol: string; decimals: number; rpcUrls: string[] },
      address: string,
      key: string,
    ) => {
      if (chain.rpcUrls.length === 0) {
        warnings.push(`${chain.name}: RPC unavailable`);
        return;
      }
      const rpc = new EvmRpc(chain.rpcUrls);
      const [nativeResult, tokensResult] = await Promise.allSettled([
        rpc.getBalance(address),
        this.market.walletTokens(address, chain.reference),
      ]);
      const accountWarnings: string[] = [];
      let native: DraftHolding | null = null;
      if (nativeResult.status === "fulfilled") {
        native = {
          symbol: chain.nativeSymbol,
          name: chain.nativeSymbol,
          decimals: chain.decimals,
          raw: nativeResult.value.toString(),
          priceAsset: nativePriceAsset(chain.nativeSymbol),
        };
      } else {
        accountWarnings.push("Native balance unavailable");
      }
      let tokens: DraftHolding[] = [];
      if (tokensResult.status === "fulfilled") {
        tokens = tokensResult.value
          .filter((t) => rawIsPositive(t.amount))
          .map<DraftHolding>((t) => ({
            symbol: t.symbol,
            name: t.name,
            contract: t.token.toLowerCase(),
            decimals: t.decimals,
            raw: t.amount,
            directPriceUsd: typeof t.priceUsd === "number" && Number.isFinite(t.priceUsd) ? t.priceUsd : null,
          }));
      } else {
        accountWarnings.push("Token balances unavailable");
      }
      if (!native && tokens.length === 0) {
        warnings.push(`${chain.name}: balances unavailable`);
        return;
      }
      addDraft(key, {
        kind,
        namespace: EIP155_NAMESPACE,
        chain: chain.name,
        native: native ?? {
          symbol: chain.nativeSymbol,
          name: chain.nativeSymbol,
          decimals: chain.decimals,
          raw: "0",
          priceAsset: nativePriceAsset(chain.nativeSymbol),
        },
        tokens,
        warnings: accountWarnings,
      });
    };

    const jobs: Array<Promise<void>> = [];
    const scheduled = new Set<string>();
    const schedule = (key: string, run: () => Promise<void>) => {
      if (scheduled.has(key)) return;
      scheduled.add(key);
      jobs.push(run());
    };
    for (const row of chainRows) {
      if (row.chain.namespace === SOLANA_NAMESPACE) {
        const kind: AccountKind = row.accountType === ACCOUNT_TYPE_SMART ? "smart_account" : "linked_wallet";
        const key = `${kind}:${SOLANA_NAMESPACE}:${row.chain.reference}:${row.address}`;
        schedule(kind === "smart_account" ? key : `linked:${SOLANA_NAMESPACE}:${row.chain.reference}:${row.address}`, () =>
          readSolana(kind, row.chain, row.address, kind === "smart_account" ? `smart:${SOLANA_NAMESPACE}:${row.chain.reference}:${row.address}` : `linked:${SOLANA_NAMESPACE}:${row.chain.reference}:${row.address}`),
        );
      } else if (row.chain.namespace === EIP155_NAMESPACE) {
        const kind: AccountKind = row.accountType === ACCOUNT_TYPE_SMART ? "smart_account" : "linked_wallet";
        const key = kind === "smart_account"
          ? `smart:${EIP155_NAMESPACE}:${row.chain.reference}:${row.address}`
          : `linked:${EIP155_NAMESPACE}:${row.chain.reference}:${row.address}`;
        schedule(key, () => readEvmChain(kind, row.chain, row.address, key));
      }
    }
    for (const credential of credentials) {
      if (credential.provider === SOLANA_NAMESPACE) {
        if (!solanaChain) {
          warnings.push("Solana mainnet chain is not registered");
          continue;
        }
        const key = `linked:${SOLANA_NAMESPACE}:${solanaChain.reference}:${credential.providerUserId}`;
        schedule(key, () => readSolana("linked_wallet", solanaChain, credential.providerUserId, key));
      } else if (credential.provider === EIP155_NAMESPACE) {
        for (const chain of evmChains) {
          const key = `linked:${EIP155_NAMESPACE}:${chain.reference}:${credential.providerUserId}`;
          schedule(key, () => readEvmChain("linked_wallet", chain, credential.providerUserId, key));
        }
      }
    }
    await Promise.allSettled(jobs);
    drafts.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "smart_account" ? -1 : 1;
      if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
      return a.chain.localeCompare(b.chain);
    });

    const priceAssets = new Set<string>();
    for (const draft of drafts) {
      if (draft.native.priceAsset) priceAssets.add(draft.native.priceAsset);
      for (const token of draft.tokens) if (token.priceAsset) priceAssets.add(token.priceAsset);
    }
    const quotes = await this.loadQuotes([...priceAssets].slice(0, MAX_PRICE_ASSETS));

    let totalUsd = 0;
    let unpricedHoldings = 0;
    const accounts: WalletPortfolioView["accounts"] = [];
    for (const draft of drafts) {
      const resolve = (h: DraftHolding): WalletPortfolioView["accounts"][number]["native"] => {
        const quote = h.priceAsset ? quotes.get(h.priceAsset) : undefined;
        const priceUsd =
          h.directPriceUsd !== undefined
            ? h.directPriceUsd
            : quote?.priceUsd ?? null;
        const amount = formatUnits(h.raw, h.decimals);
        const valueUsd =
          priceUsd !== null && Number.isFinite(priceUsd) ? round2(Number(amount) * priceUsd) : null;
        if (rawIsPositive(h.raw)) {
          if (valueUsd !== null) totalUsd += valueUsd;
          else unpricedHoldings += 1;
        }
        return {
          symbol: h.symbol ?? quote?.symbol ?? null,
          name: h.name ?? quote?.name ?? null,
          ...(h.mint ? { mint: h.mint } : {}),
          ...(h.contract ? { contract: h.contract } : {}),
          decimals: h.decimals,
          amount,
          priceUsd,
          valueUsd,
        };
      };
      const native = resolve(draft.native);
      const allTokens = draft.tokens.map(resolve).sort((a, b) => {
        const av = a.valueUsd ?? -1;
        const bv = b.valueUsd ?? -1;
        if (bv !== av) return bv - av;
        return (a.symbol ?? a.mint ?? a.contract ?? "").localeCompare(b.symbol ?? b.mint ?? b.contract ?? "");
      });
      const tokens = allTokens.slice(0, MAX_TOKENS_PER_ACCOUNT);
      const tokensTruncated = allTokens.length - tokens.length;
      accounts.push({
        kind: draft.kind,
        namespace: draft.namespace,
        chain: draft.chain,
        native,
        tokens,
        ...(tokensTruncated > 0 ? { tokensTruncated } : {}),
        ...(draft.warnings.length > 0 ? { warnings: draft.warnings } : {}),
      });
    }
    if (truncatedAccounts > 0) warnings.push(`${truncatedAccounts} account(s) omitted (limit ${MAX_ACCOUNTS})`);
    if (drafts.length === 0) warnings.push("No wallet accounts found for this identity");

    return {
      capturedAt: new Date().toISOString(),
      fiat: await fiatPromise,
      totals: {
        cryptoValueUsd: round2(totalUsd),
        unpricedHoldings,
        pricingComplete: unpricedHoldings === 0,
        accounts: accounts.length,
      },
      accounts,
      warnings,
    };
  }

  private async loadQuotes(assets: string[]): Promise<Map<string, QuoteMeta>> {
    const out = new Map<string, QuoteMeta>();
    if (assets.length === 0) return out;
    try {
      const { quotes } = await this.market.quotes(assets);
      for (const quote of quotes) {
        const price = typeof quote.priceUsd === "number" && Number.isFinite(quote.priceUsd) && quote.priceUsd > 0
          ? quote.priceUsd
          : null;
        out.set(quote.asset, {
          priceUsd: price,
          symbol: typeof quote.symbol === "string" && quote.symbol ? quote.symbol : null,
          name: typeof quote.name === "string" && quote.name ? quote.name : null,
        });
      }
    } catch {
      // Pricing is best-effort; holdings still return exact amounts.
    }
    return out;
  }
}
