import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, randomUUID } from "node:crypto";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import { JupiterProvider, SOL_MINT } from "../../../../integrations/market/jupiter-provider";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { relayerKeypair } from "../../../../shared/solana-relay";
import type { SolanaSelection } from "../../../../shared/chains";
import { capMapSize } from "../../../../shared/bounded-cache";

const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** Platform fees are only accepted in these three assets. */
const FEE_MINTS = new Set([SOL_MINT, USDC_MINT, USDT_MINT]);
const QUOTE_TTL_MS = 30_000;

export interface SwapQuoteInput {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps?: number;
}

export interface SwapQuoteView {
  quoteId: string;
  /** Swap aggregator that produced the route. */
  provider: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  minOut: string;
  slippageBps: number;
  priceImpactPct: string | null;
  routeLabels: string[];
  /** Address lookup tables for client-built external-wallet swaps. */
  lookupTables: string[];
  feeBps: number;
  feeMint: string;
  feeAmount: string;
  feeAccount: string;
  taker: string;
  calls: { target: string; metas: { address: string; writable: boolean; signer: boolean }[]; data: string }[];
  expiresAt: number;
}

@Injectable()
export class SwapService {
  private quotes = new Map<string, { pid: string; callsHash: string; expiresAt: number; lookupTables: string[] }>();
  /** Fee ATAs already confirmed on chain, keyed by cluster reference + ATA address. */
  private feeAccounts = new Set<string>();
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly chains: ChainRegistryService,
    private readonly jupiter: JupiterProvider,
  ) {}

  private get pidSolana() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("@peridotvault/pid-solana") as typeof import("@peridotvault/pid-solana");
  }

  private feeBps(): number {
    const raw = Number(this.config.get<string>("PID_SWAP_FEE_BPS") ?? "50");
    if (!Number.isFinite(raw)) return 50;
    return Math.max(0, Math.min(100, Math.round(raw)));
  }

  /** Fee coin for a pair: only SOL/USDC/USDT (prefer the side Jupiter charges by default). */
  private feeMintFor(inputMint: string, outputMint: string): string | null {
    const preferred = inputMint === SOL_MINT ? outputMint : inputMint;
    if (FEE_MINTS.has(preferred)) return preferred;
    const other = inputMint === SOL_MINT ? SOL_MINT : outputMint;
    return FEE_MINTS.has(other) ? other : null;
  }

  private hashCalls(calls: unknown): string {
    return createHash("sha256").update(JSON.stringify(calls)).digest("hex");
  }

  /** CreateIdempotent ATA for the fee account, paid by the swapper (one-time rent). */
  private feeAtaSetupCall(payer: string, feeAccount: string, owner: string, mint: string): SwapQuoteView["calls"][number] {
    return {
      target: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      metas: [
        { address: payer, writable: true, signer: true },
        { address: feeAccount, writable: true, signer: false },
        { address: owner, writable: false, signer: false },
        { address: mint, writable: false, signer: false },
        { address: "11111111111111111111111111111111", writable: false, signer: false },
        { address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", writable: false, signer: false },
      ],
      data: Buffer.from([1]).toString("base64url"),
    };
  }

  async quote(pid: string, input: SwapQuoteInput, selection?: SolanaSelection, owner?: string): Promise<SwapQuoteView> {
    if (!PUBKEY_RE.test(input.inputMint) || !PUBKEY_RE.test(input.outputMint)) throw new BadRequestException("Invalid mint");
    if (input.inputMint === input.outputMint) throw new BadRequestException("Choose a different receiving token");
    if (!/^\d+$/.test(input.amount) || BigInt(input.amount) <= 0n || input.amount.length > 24) {
      throw new BadRequestException("Invalid swap amount");
    }
    const slippageBps = Math.max(1, Math.min(500, Math.round(input.slippageBps ?? 100)));
    const solChain = await this.chains.solanaChain(selection).catch(() => undefined);
    if (!solChain) throw new NotFoundException("Solana chain is not registered");
    let taker: string;
    if (owner) {
      // External wallet (Phantom): must be a linked Solana credential of this identity.
      const linked = await this.prisma.identityCredential.findFirst({
        where: { pid, provider: "solana", providerUserId: owner },
        select: { id: true },
      });
      if (!linked) throw new NotFoundException("Wallet is not linked to this identity");
      taker = owner;
    } else {
      const chain = await this.prisma.chain.findUnique({
        where: { namespace_reference: { namespace: "solana", reference: solChain.reference } },
      });
      if (!chain) throw new NotFoundException("Solana chain is not registered");
      const account = await this.prisma.chainAccount.findFirst({
        where: { pid, chainId: chain.id, accountType: "smart_account" },
      });
      if (!account) throw new NotFoundException("Account not found");
      if (account.status !== "active") throw new ConflictException("Activate your smart account before buying");
      taker = account.address;
    }
    // Fee treasury is the existing SVM relayer wallet (RELAYER_SVM_SECRET_KEY);
    // no separate treasury env var.
    let treasury: string;
    try {
      treasury = relayerKeypair(this.pidSolana, this.config).publicKey.toBase58();
    } catch {
      throw new ServiceUnavailableException("Swap treasury is not configured");
    }
    const feeMint: string | null = this.feeMintFor(input.inputMint, input.outputMint);
    // Pairs with no accepted fee coin still swap, without a platform fee.
    const feeBps = feeMint ? this.feeBps() : 0;
    let feeAccount = "";
    if (feeMint && feeBps > 0) {
      try {
        const { PublicKey, deriveAssociatedTokenAddress } = this.pidSolana;
        feeAccount = (await deriveAssociatedTokenAddress(new PublicKey(treasury), new PublicKey(feeMint), true)).toBase58();
      } catch {
        throw new BadRequestException("Invalid treasury or mint");
      }
    }
    let built;
    try {
      built = await this.jupiter.build({
        inputMint: input.inputMint,
        outputMint: input.outputMint,
        amount: input.amount,
        slippageBps,
        taker,
        ...(feeAccount ? { feeAccount } : {}),
        platformFeeBps: feeBps,
      });
      if (feeAccount && feeMint) {
        const feeKey = `${solChain.reference}:${feeAccount}`;
        let exists = this.feeAccounts.has(feeKey);
        if (!exists) {
          try {
            const { PublicKey, SolanaRpc } = this.pidSolana;
            const rpcUrl = await this.chains.solanaRpcUrl(selection);
            exists = (await new SolanaRpc(rpcUrl).getAccountInfo(new PublicKey(feeAccount))) !== null;
            if (exists) this.feeAccounts.add(feeKey);
          } catch {
            // RPC unavailable: fall through to the idempotent create in the swap tx.
          }
        }
        if (!exists) {
          const metas = built.calls.reduce((n, c) => n + c.metas.length, 0);
          if (built.calls.length >= 8 || metas + 6 > 128) throw new Error("Swap needs too many instructions");
          built = { ...built, calls: [this.feeAtaSetupCall(taker, feeAccount, treasury, feeMint), ...built.calls] };
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (/rate-limited/i.test(message)) {
        throw new ServiceUnavailableException("Swap is busy right now — try again in a few seconds.");
      }
      if (
        /HTTP 4\d\d/.test(message) ||
        /Unsupported swap|Invalid swap|Missing swap|Swap (data|needs|mints|amount)|delegate/.test(message)
      ) {
        throw new BadRequestException("No swap route available");
      }
      throw new ServiceUnavailableException("Swap quote unavailable");
    }
    const quoteId = randomUUID();
    const expiresAt = Date.now() + QUOTE_TTL_MS;
    const calls = built.calls;
    const lookupTables = built.lookupTables ?? [];
    // Smart-account quotes are relayed through execute-batch and bound to the
    // stored call hash; an external wallet signs its own transaction, so its
    // quote is never replayed through the relayer.
    if (!owner) {
      this.quotes.set(quoteId, { pid, callsHash: this.hashCalls(calls), expiresAt, lookupTables });
      if (this.quotes.size > 5000) {
        const now = Date.now();
        for (const [id, q] of this.quotes) if (q.expiresAt <= now) this.quotes.delete(id);
        // Hard cap even if a burst is still inside its TTL: evict oldest insertions.
        capMapSize(this.quotes, 5000);
      }
    }
    return {
      quoteId,
      provider: "jupiter",
      inputMint: built.inputMint,
      outputMint: built.outputMint,
      inAmount: built.inAmount,
      outAmount: built.outAmount,
      minOut: built.otherAmountThreshold,
      slippageBps,
      priceImpactPct: built.priceImpactPct,
      routeLabels: built.routeLabels,
      lookupTables,
      feeBps,
      feeMint: feeMint ?? input.inputMint,
      feeAmount: (() => {
        if (!feeMint || feeBps <= 0) return "0";
        const basis = feeMint === built.outputMint && built.outputMint !== built.inputMint ? built.outAmount : built.inAmount;
        return ((BigInt(basis) * BigInt(feeBps)) / 10_000n).toString();
      })(),
      feeAccount,
      taker,
      calls,
      expiresAt,
    };
  }

  /**
   * Bind execute-batch calls to the server-issued quote (no tampering/expiry).
   * Keeps the quote usable for the SDK's single retry (stale nonce/fee drift)
   * and returns the lookup tables so the relayer can build a v0 transaction.
   */
  verifyQuote(pid: string, quoteId: string, calls: unknown): string[] {
    const quote = this.quotes.get(quoteId);
    if (!quote || quote.pid !== pid || quote.expiresAt <= Date.now()) {
      this.quotes.delete(quoteId);
      throw new ConflictException("Swap quote expired — refresh and try again");
    }
    if (quote.callsHash !== this.hashCalls(calls)) {
      throw new BadRequestException("Swap instructions do not match the quote");
    }
    return quote.lookupTables;
  }
}
