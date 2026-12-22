import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Intent, IntentStatus, Transaction, TransactionStatus } from "@prisma/client";
import { ACCOUNT_TYPE_SMART, SOLANA_NAMESPACE, SolanaSelection } from "../../../../shared/chains";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { isP2002 } from "../../../../shared/db/prisma-error";
import { SecurityEventService } from "../../../../shared/security/security-event.service";

const INTENT_TTL_MS = 5 * 60 * 1000; // PRD_v4 §22: intent expiration
const SOLANA_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type IntentType = "WITHDRAW_SOL" | "WITHDRAW_TOKEN";

export interface IntentInput {
  type: IntentType;
  payload: {
    amount: string;
    destination?: string; // WITHDRAW_SOL
    mint?: string; // WITHDRAW_TOKEN
    destinationAta?: string; // WITHDRAW_TOKEN
  };
}

export interface IntentView {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  status: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface TransactionView {
  id: string;
  intentId: string | null;
  type: string | null;
  amount: string | null;
  asset: string | null;
  direction: string | null;
  counterparty: string | null;
  chain: string;
  network: string;
  txHash: string | null;
  status: string;
  createdAt: Date;
  confirmedAt: Date | null;
}

export interface ActivityInput {
  type: "DEPOSIT" | "WITHDRAW" | "ACTIVATION";
  amount: string; // lamports / raw token units as decimal string
  asset: string;
  direction: "in" | "out";
  counterparty?: string;
  txHash?: string;
}

function toIntentView(i: Intent): IntentView {
  return { id: i.id, type: i.type, payload: i.payload as Record<string, unknown>, status: i.status, expiresAt: i.expiresAt, createdAt: i.createdAt };
}

function toTxView(t: Transaction): TransactionView {
  return {
    id: t.id,
    intentId: t.intentId,
    type: t.type,
    amount: t.amount == null ? null : t.amount.toString(),
    asset: t.asset,
    direction: t.direction,
    counterparty: t.counterparty,
    chain: t.chain,
    network: t.network,
    txHash: t.txHash,
    status: t.status,
    createdAt: t.createdAt,
    confirmedAt: t.confirmedAt,
  };
}

@Injectable()
export class IntentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly security: SecurityEventService,
    private readonly chains: ChainRegistryService,
  ) {}

  /** Activity label for the selected chain (default = current behavior). */
  private async network(selection?: SolanaSelection): Promise<string> {
    return this.chains.networkLabel(selection);
  }

  /** The identity's smart-account chain row (ownership from token). */
  private async resolveAccount(pid: string) {
    const smart = await this.prisma.chainAccount.findFirst({
      where: { pid, status: "active", accountType: ACCOUNT_TYPE_SMART },
    });
    if (!smart) throw new NotFoundException("Account not found");
    return { smart };
  }

  private async assertAuthority(pid: string): Promise<void> {
    const count = await this.prisma.authority.count({ where: { pid, status: "active" } });
    if (count === 0) throw new BadRequestException("No registered credentials");
  }

  private assertPubkey(value: string | undefined, field: string): void {
    if (!value || !SOLANA_PUBKEY_RE.test(value)) {
      throw new BadRequestException(`${field} is invalid`);
    }
  }

  private assertAmount(amount: string | undefined): void {
    if (!amount || !/^\d+$/.test(amount) || BigInt(amount) <= 0n) {
      throw new BadRequestException("Amount must be greater than 0");
    }
  }

  async createIntent(pid: string, input: IntentInput, selection?: SolanaSelection): Promise<IntentView> {
    const { smart } = await this.resolveAccount(pid);
    await this.assertAuthority(pid);

    // §5.5 policy: shape + ownership + destination/amount validation.
    this.assertAmount(input.payload.amount);
    if (input.type === "WITHDRAW_SOL") {
      this.assertPubkey(input.payload.destination, "Tujuan");
      if (input.payload.destination === smart.address) {
        throw new BadRequestException("Destination cannot be the smart account itself");
      }
    } else if (input.type === "WITHDRAW_TOKEN") {
      this.assertPubkey(input.payload.mint, "Mint");
      this.assertPubkey(input.payload.destinationAta, "Tujuan");
    } else {
      throw new BadRequestException("Unsupported intent type");
    }

    const intent = await this.prisma.intent.create({
      data: {
        pid,
        type: input.type,
        payload: {
          ...input.payload,
          chain: "solana",
          network: await this.network(selection),
          pid,
          smartAccountAddress: smart.address,
        },
        expiresAt: new Date(Date.now() + INTENT_TTL_MS),
      },
    });

    await this.security.log(pid, "intent.created", { intentId: intent.id, type: intent.type });
    return toIntentView(intent);
  }

  async getIntent(pid: string, intentId: string): Promise<IntentView> {
    const intent = await this.prisma.intent.findFirst({
      where: { id: intentId, pid },
    });
    if (!intent) throw new NotFoundException("Intent not found");
    return toIntentView(intent);
  }

  /**
   * Record an executed transaction against a pending, unexpired intent (single-use replay
   * protection + audit trail, PRD_v4 §22). The on-chain submission itself runs through the
   * SDK/adapter; this records the outcome.
   */
  async recordTransaction(
    pid: string,
    input: { intentId: string; txHash: string; network?: string; chain?: { namespace: string; reference: string } },
    selection?: SolanaSelection,
  ): Promise<TransactionView> {
    const { smart } = await this.resolveAccount(pid);
    const intent = await this.prisma.intent.findFirst({
      where: { id: input.intentId, pid },
    });
    if (!intent) throw new NotFoundException("Intent not found");

    if (intent.status !== "pending") {
      await this.security.log(pid, "intent.replay_rejected", { intentId: intent.id });
      throw new BadRequestException("Intent has already been used");
    }
    if (intent.expiresAt < new Date()) {
      await this.security.log(pid, "intent.expired", { intentId: intent.id });
      throw new BadRequestException("Intent has expired");
    }

    // Server-asserted network: when `chain` is present it wins over any
    // client-sent `network`. Resolved pre-write — unknown/inactive reference
    // or wrong namespace throws 4xx with no row created and intent untouched.
    let network: string;
    if (input.chain) {
      if (input.chain.namespace !== SOLANA_NAMESPACE) {
        throw new BadRequestException("Unsupported chain namespace");
      }
      if (!input.chain.reference || typeof input.chain.reference !== "string") {
        throw new BadRequestException("Chain reference is invalid");
      }
      const chains = await this.chains.activeChains();
      const row = chains.find(
        (c) => c.namespace === SOLANA_NAMESPACE && c.reference === input.chain!.reference,
      );
      if (!row) throw new NotFoundException("Chain not found");
      network = row.isTestnet ? "devnet" : "mainnet-beta";
    } else {
      network = input.network ?? (await this.network(selection));
    }

    const tx = await this.prisma.transaction.create({
      data: {
        pid,
        chainAccountId: smart.id,
        intentId: intent.id,
        chain: "solana",
        network,
        txHash: input.txHash,
        status: "submitted" as TransactionStatus,
      },
    }).catch((err: unknown) => {
      // Cross-intent same-signature replay: the txHash UNIQUE index is the
      // backstop (ANT-254) — map the P2002 to a 400, never a 500.
      if (isP2002(err)) throw new BadRequestException("signature already recorded");
      throw err;
    });
    await this.prisma.intent.update({ where: { id: intent.id }, data: { status: "executed" as IntentStatus } });

    await this.security.log(pid, "intent.executed", { intentId: intent.id, txHash: input.txHash });
    return toTxView(tx);
  }

  async getTransaction(pid: string, txId: string): Promise<TransactionView> {
    const tx = await this.prisma.transaction.findFirst({
      where: { id: txId, pid },
    });
    if (!tx) throw new NotFoundException("Transaction not found");
    return toTxView(tx);
  }

  /** Newest-first activity history for the identity's default account. */
  async listTransactions(pid: string, take = 50): Promise<TransactionView[]> {
    const txs = await this.prisma.transaction.findMany({
      where: { pid },
      orderBy: { createdAt: "desc" },
      take,
    });
    return txs.map(toTxView);
  }

  /**
   * Record a completed on-chain operation (deposit/withdrawal/activation) directly as a
   * Transaction row — the activity-history record. No intent lifecycle involved.
   */
  async recordActivity(pid: string, input: ActivityInput, selection?: SolanaSelection): Promise<TransactionView> {
    const { smart } = await this.resolveAccount(pid);
    const tx = await this.prisma.transaction.create({
      data: {
        pid,
        chainAccountId: smart.id,
        type: input.type,
        amount: BigInt(input.amount),
        asset: input.asset,
        direction: input.direction,
        counterparty: input.counterparty ?? null,
        chain: "solana",
        network: await this.network(selection),
        txHash: input.txHash ?? null,
        status: "submitted" as TransactionStatus,
      },
    }).catch((err: unknown) => {
      // Same backstop as recordTransaction (ANT-254): duplicate signature → 400.
      if (isP2002(err)) throw new BadRequestException("signature already recorded");
      throw err;
    });
    await this.security.log(pid, "activity.recorded", { txId: tx.id, type: input.type });
    return toTxView(tx);
  }

  /** Expired intents are marked expired (never executed) — run by a sweep or on access. */
  async expireStale(): Promise<number> {
    const result = await this.prisma.intent.updateMany({
      where: { status: "pending", expiresAt: { lt: new Date() } },
      data: { status: "expired" as IntentStatus },
    });
    return result.count;
  }
}