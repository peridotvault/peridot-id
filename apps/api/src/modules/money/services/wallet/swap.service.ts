import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, randomUUID } from "node:crypto";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import { JupiterProvider, SOL_MINT } from "../../../../integrations/market/jupiter-provider";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { relayerKeypair } from "../../../../shared/solana-relay";
import type { SolanaSelection } from "../../../../shared/chains";

const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const QUOTE_TTL_MS = 30_000;

export interface SwapQuoteInput {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps?: number;
}

export interface SwapQuoteView {
  quoteId: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  minOut: string;
  slippageBps: number;
  priceImpactPct: string | null;
  routeLabels: string[];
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
  private quotes = new Map<string, { pid: string; callsHash: string; expiresAt: number }>();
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

  private hashCalls(calls: unknown): string {
    return createHash("sha256").update(JSON.stringify(calls)).digest("hex");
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
    const feeBps = this.feeBps();
    const feeMint = input.inputMint === SOL_MINT ? input.outputMint : input.inputMint;
    let feeAccount: string;
    try {
      const { PublicKey, deriveAssociatedTokenAddress } = this.pidSolana;
      feeAccount = (await deriveAssociatedTokenAddress(new PublicKey(treasury), new PublicKey(feeMint), true)).toBase58();
    } catch {
      throw new BadRequestException("Invalid treasury or mint");
    }
    let built;
    try {
      built = await this.jupiter.build({
        inputMint: input.inputMint,
        outputMint: input.outputMint,
        amount: input.amount,
        slippageBps,
        taker,
        feeAccount,
        platformFeeBps: feeBps,
      });
    } catch (e) {
      const status = e instanceof Error && /HTTP 4\d\d/.test(e.message) ? 400 : 503;
      if (status === 400) throw new BadRequestException("No swap route available");
      throw new ServiceUnavailableException("Swap quote unavailable");
    }
    const quoteId = randomUUID();
    const expiresAt = Date.now() + QUOTE_TTL_MS;
    const calls = built.calls;
    // Smart-account quotes are relayed through execute-batch and bound to the
    // stored call hash; an external wallet signs its own transaction, so its
    // quote is never replayed through the relayer.
    if (!owner) {
      this.quotes.set(quoteId, { pid, callsHash: this.hashCalls(calls), expiresAt });
      if (this.quotes.size > 5000) {
        const now = Date.now();
        for (const [id, q] of this.quotes) if (q.expiresAt <= now) this.quotes.delete(id);
      }
    }
    return {
      quoteId,
      inputMint: built.inputMint,
      outputMint: built.outputMint,
      inAmount: built.inAmount,
      outAmount: built.outAmount,
      minOut: built.otherAmountThreshold,
      slippageBps,
      priceImpactPct: built.priceImpactPct,
      routeLabels: built.routeLabels,
      feeBps,
      feeMint,
      feeAmount: ((BigInt(built.inAmount) * BigInt(feeBps)) / 10_000n).toString(),
      feeAccount,
      taker,
      calls,
      expiresAt,
    };
  }

  /** Bind execute-batch calls to the server-issued quote (no tampering/expiry). */
  verifyQuote(pid: string, quoteId: string, calls: unknown): void {
    const quote = this.quotes.get(quoteId);
    if (!quote || quote.pid !== pid || quote.expiresAt <= Date.now()) {
      throw new ConflictException("Swap quote expired — refresh and try again");
    }
    if (quote.callsHash !== this.hashCalls(calls)) {
      throw new BadRequestException("Swap instructions do not match the quote");
    }
    this.quotes.delete(quoteId);
  }
}
