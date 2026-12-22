// Peridot-sponsored withdrawals (V3 authorization). The smart account (PDA) cannot be a
// Solana fee payer, so Peridot's relayer signs the transaction and floats the network fee;
// the smart account reimburses the attested `networkFee` in full to the relayer plus the
// on-chain-recomputed `protocolFee` to the canonical revenue vault — atomically, in the
// same transaction. The passkey signs the intent plus a `feePolicyVersion` (never amounts);
// the program enforces the rate, recipients, and formula. The server validates shape,
// balance, TTL, policy, and quote drift — and reconciles attested vs actual post-confirmation.

import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ChainAccount, Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import type { Keypair, PasskeyAssertion, PublicKey, SolanaAdapter } from "@peridotvault/pid-solana";
import type { AgentPaymentFundingPlan } from "@peridotvault/pid-types";
import {
  AgentPaymentDispatchGate,
  toNestAgentPaymentError,
} from "../agent-payments/agent-payment-dispatch.gate";
import { boundOperationHash } from "../../../../shared/agent-payment-dispatch";
import { coseToCompressedSecp256r1 } from "../../../../shared/cose";
import { requireActiveAuthority } from "../../../../shared/activation";
import { ACCOUNT_TYPE_SMART, SOLANA_NAMESPACE, SolanaSelection, solanaReferenceFor } from "../../../../shared/chains";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import {
  exceedsDriftBound,
  exceedsMaxTotalFee,
  feePolicyVersion as configuredPolicyVersion,
  protocolFeeBps,
  solanaProtocolFeeOf,
  QUOTE_TTL_SECS,
  relayerKeypair,
  solanaAdapter,
} from "../../../../shared/solana-relay";
import { FeePolicyService } from "../fee/fee-policy.service";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { SecurityEventService } from "../../../../shared/security/security-event.service";
import { CircuitBreakerService } from "../relayer/circuit-breaker.service";
import {
  BROADCAST_CHAIN_SOLANA,
  ChainStateResolution,
  PreparedTx,
  RelayerIdempotencyService,
  planSlotSend,
} from "../relayer/relayer-idempotency.service";
import {
  IntentRejectionCause,
  RelayerH1Events,
  SponsoredEntryPoint,
  absorbedLoss,
  fmtBaseUnits,
} from "../../../../shared/relayer-events";

export interface ChainEcho {
  namespace: "solana";
  reference: string;
}

/**
 * ANT-729 (WS3, spec WS1 §7.1): lazy-activation segment of a quote. Always
 * present so clients never branch on version: `mode: "none"` + `required:
 * false` preserves today's behavior byte-for-byte for ACTIVE accounts (AC-15).
 */
export type ActivationMode = "none" | "svm-composite" | "svm-fallback-2step";
export interface ActivationQuote {
  /** True when the account is not yet ACTIVE and this quote funds its creation. */
  required: boolean;
  /** True when `estimate` is already inside `totalFee` (no hidden surcharge). */
  includedInTotal: boolean;
  /** Base-unit estimate of the creation cost (`rent(80B) + composite message fee`). */
  estimate: string;
  /** Human-readable basis of `estimate` (audit trail, not machine-parsed). */
  estimateBasis: string;
  /** How the submit will land the activation (`none` = already ACTIVE). */
  mode: ActivationMode;
}

export interface WithdrawQuote {
  /** Realtime network-cost estimate the backend will attest near (lamports). */
  networkFeeLamports: string;
  /** Fixed protocol percentage in bps for the quoted policy version. */
  protocolFeeBps: number;
  /** Fee-policy version the quote was computed under (client must sign this). */
  feePolicyVersion: number;
  /** networkFee + protocolFee at quote time (informational — settles at submit-time values). */
  totalFeeLamports: string;
  chainTime: number;
  /** Canonical revenue vault receiving the protocol fee (informational — enforced on-chain). */
  treasury: string;
  /** Additive CAIP-2 echo of the active Solana chain (omitted when registry has none). */
  chain?: ChainEcho;
  // --- Fee-policy v2 canonical quote shape (ANT-544 §4.1; contract-first field names) ---
  /** Canonical alias of networkFeeLamports (base units, decimal string). */
  networkFee: string;
  /** platform fee: floor(networkFee×bps/10_000), pure percentage (base units). */
  platformFee: string;
  /** Solana-legacy alias of platformFee (lamports). */
  protocolFeeLamports: string;
  /** networkFee + platformFee at quote time (canonical alias of totalFeeLamports). */
  totalFee: string;
  /**
   * User-approved upper bound offered for the passkey-signed V4 authorization
   * (defaults to totalFee; the client MAY offer a higher bound for drift
   * headroom — submit enforces `totalFee ≤ maxTotalFee`, fail-closed).
   */
  maxTotalFee: string;
  /** Legacy alias of maxTotalFee (lamports). */
  suggestedMaxTotalFee: string;
  /** minima leg — always "0" since ANT-743 (kept for shape compatibility). */
  chainMinBaseUnits: string;
  /** Informational quote id (submit re-attests — the id is not replay-checked). */
  quoteId: string;
  /** Quote timestamps (ISO-8601; `expiresAt − quotedAt` ≤ 300s, NFR-3). */
  quotedAt: string;
  expiresAt: string;
  /** Lazy-activation segment (spec WS1 §7.1; always present — AC-15). */
  activation: ActivationQuote;
}

/** Passkey-signed first-action authorization (spec WS1 §7.2). */
export interface FirstActionAuth {
  /** Chain-time expiry (unix seconds) the activation passkey signed against. */
  expiry: number;
  /** Signed fee-policy version for the activation leg (must equal quote version). */
  feePolicyVersion: number;
  /** The quoted activation estimate the client signed against (drift reference). */
  quotedActivationLamports: string;
  /** User-approved upper bound on the activation leg's `networkFee + platformFee`. */
  maxTotalFeeLamports: string;
  assertion: { id: string; signature: string; authenticatorData: string; clientDataJSON: string };
}

export interface SponsoredWithdrawResult {
  signature: string;
  networkFeeLamports: string;
  protocolFeeLamports: string;
  status: "confirmed" | "pending";
  /** Present when the signed version trails the active policy by one (NFR-6/AC-11). */
  feePolicyWarning?: string;
  /** How the activation landed on a first-action submit (absent = already ACTIVE). */
  activation?: { mode: Exclude<ActivationMode, "none"> };
}

/** Maximum authorization lifetime (seconds) — bounds cross-cluster replay. */
const MAX_TTL_SECS = 600;

interface AgentWithdrawContext {
  intentId: string;
  version: number;
  plan: AgentPaymentFundingPlan;
  deadlineMs: number;
  /** Pre-signature dispatch claim created via /v1/agent/payments/:id/dispatch. */
  claimId: string;
  /** Intent version after the claim (the value expected by markBroadcast). */
  claimedVersion: number;
}

interface SponsoredWithdrawDto {
  asset: string;
  to: string;
  depositAddress?: string;
  amount: string;
  nonce: string;
  expiry: number;
  feePolicyVersion: number;
  quotedNetworkFeeLamports: string;
  maxTotalFeeLamports: string;
  assertion: { id: string; signature: string; authenticatorData: string; clientDataJSON: string };
  activation?: FirstActionAuth;
  agentPaymentIntentId?: string;
  agentPaymentVersion?: number;
  agentPaymentClaimId?: string;
}

interface WithdrawRelay {
  networkFeeLamports: string;
  protocolFeeLamports: string;
  feePolicyVersion: number;
  chainNonce: string;
  /** Persisted relayer slot key the original operation was admitted under. */
  slotKey?: string;
}

interface BoundWithdraw {
  operationHash: string;
  operation: Record<string, unknown>;
  firstAction: boolean;
  chainTxHash: string | null;
  signedOperationRef: string | null;
  slotHash: string;
  relay: WithdrawRelay | null;
}

@Injectable()
export class SponsoredWithdrawService {
  private readonly logger = new Logger(SponsoredWithdrawService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly security: SecurityEventService,
    private readonly chains: ChainRegistryService,
    private readonly idempotency: RelayerIdempotencyService,
    private readonly breaker: CircuitBreakerService,
    private readonly agentPayments: AgentPaymentDispatchGate,
    @Optional() private readonly fees?: FeePolicyService,
  ) {}

  private policyVersion(): number {
    return configuredPolicyVersion();
  }

  /**
   * H2 slot key: sha256 over the canonical intent + the user's assertion
   * signature. Same signed intent ⇒ same hash (idempotent retry); a re-sign
   * under the same nonce ⇒ different hash ⇒ conflicting-nonce-reuse rejection.
   * Wire bytes (blockhash) may vary per attempt — replay safety is the nonce.
   */
  private intentHash(entryPoint: SponsoredEntryPoint, signatureB64: string, parts: unknown[]): string {
    const h = createHash("sha256");
    h.update(JSON.stringify([entryPoint, ...parts]));
    h.update(signatureB64);
    return h.digest("hex");
  }

  /**
   * N9: exact chain-state check for one persisted Solana transaction identity.
   * Only the exact signature is ever inspected — never generic account history.
   */
  private async preparedSolanaStatus(
    adapter: SolanaAdapter,
    signature: string,
  ): Promise<"landed" | "failed" | "absent" | "unreadable"> {
    try {
      const parsed = await adapter.parseTransaction(signature);
      if (!parsed) return "absent";
      if (parsed.signature !== signature) return "unreadable";
      return parsed.err != null ? "failed" : "landed";
    } catch {
      return "unreadable";
    }
  }

  /**
   * N9: nonce consumption alone is NOT proof that THIS operation landed.
   * Attribute a signature only when the exact persisted identity is confirmed
   * on chain; otherwise return an unattributed landed state (null signature).
   */
  private async resolveSvmState(
    adapter: SolanaAdapter,
    accountAddress: string,
    expectedNonce: bigint,
    candidateSignature?: string | null,
  ): Promise<ChainStateResolution> {
    const nonceNow = await adapter.getNonceOf(accountAddress);
    if (nonceNow !== expectedNonce) {
      if (candidateSignature) {
        const status = await this.preparedSolanaStatus(adapter, candidateSignature);
        if (status === "landed") return { landed: true, signature: candidateSignature };
      }
      return { landed: true, signature: null };
    }
    return { landed: false };
  }

  /**
   * Legacy/generic duplicate-slot resolver (execute / execute-batch, unbound
   * active withdraw). N9: nonce consumption alone never attributes a signature;
   * no generic history fallback exists. Unconsumed nonce => proven non-landing
   * (null); consumed nonce without exact persisted identity => unattributed 503.
   */
  private async resolveDuplicateSlot(
    pid: string,
    adapter: SolanaAdapter,
    accountAddress: string,
    entryPoint: SponsoredEntryPoint,
    nonce: string,
    chainNonce: bigint,
    _networkFee: bigint,
    _protocolFee: bigint,
  ): Promise<SponsoredWithdrawResult | null> {
    const state = await this.resolveSvmState(adapter, accountAddress, chainNonce, null).catch(() => ({
      unreadable: true as const,
    }));
    if ("unreadable" in state) {
      throw new ServiceUnavailableException(
        "The network outcome is unclear and the request was parked for operator review — no funds moved twice",
      );
    }
    if (!state.landed) return null;
    await this.security.log(pid, RelayerH1Events.resolveLanded, {
      entryPoint,
      chain: BROADCAST_CHAIN_SOLANA,
      nonce,
      unattributed: true,
    });
    throw new ServiceUnavailableException(
      "The transaction landed but its receipt is unreadable — support has been alerted, please check state before retrying",
    );
  }

  private sendOwnershipLost(): ServiceUnavailableException {
    return new ServiceUnavailableException(
      "Send ownership was taken over — the transaction is under reconciliation; check the wallet status before retrying",
    );
  }

  private resultStatusForSlot(status: string | null): "confirmed" | "pending" {
    return status === "confirmed" || status === "resolved-landed" ? "confirmed" : "pending";
  }

  private preparedHooks(
    pid: string,
    slotNonce: string,
    ownerToken: string,
  ): { beforeSend: (prepared: PreparedTx) => Promise<void> } {
    return {
      beforeSend: async (prepared: PreparedTx) => {
        const recorded = await this.idempotency.recordPrepared(
          pid,
          slotNonce,
          BROADCAST_CHAIN_SOLANA,
          "withdraw",
          ownerToken,
          prepared.signature,
          prepared.raw,
        );
        if (!recorded) throw this.sendOwnershipLost();
      },
    };
  }

  /**
   * N10: owner-fenced activation leg. Persists the exact signed activation
   * envelope BEFORE its first network send — distinct from the withdrawal's
   * `prepared*` funding identity.
   */
  private preparedActivationHooks(
    pid: string,
    slotNonce: string,
    ownerToken: string,
    onPrepared: (prepared: PreparedTx) => void,
  ): { beforeSend: (prepared: PreparedTx) => Promise<void> } {
    return {
      beforeSend: async (prepared: PreparedTx) => {
        const recorded = await this.idempotency.recordActivationPrepared(
          pid,
          slotNonce,
          BROADCAST_CHAIN_SOLANA,
          "withdraw",
          ownerToken,
          prepared.signature,
          prepared.raw,
        );
        if (!recorded) throw this.sendOwnershipLost();
        onPrepared(prepared);
      },
    };
  }

  private async failActivation(
    pid: string,
    slotNonce: string,
    activationSignature: string,
    ownerToken: string,
  ): Promise<never> {
    // N10: terminal failure WITHOUT writing the activation signature into the
    // slot `signature` column — that column is the withdrawal/funding identity.
    await this.idempotency.recordOutcome(
      pid,
      slotNonce,
      BROADCAST_CHAIN_SOLANA,
      "withdraw",
      "failed",
      undefined,
      ownerToken,
    );
    await this.security.log(pid, "withdraw.confirm_failed", {
      entryPoint: "withdraw",
      chain: BROADCAST_CHAIN_SOLANA,
      signature: activationSignature,
      firstAction: true,
      phase: "activation",
    });
    throw new ServiceUnavailableException(
      "Activation transaction failed on chain — check the wallet status before retrying",
    );
  }

  /**
   * N10: prove the activation leg by its exact persisted signature. Landed
   * returns; failed records terminal failure; unknown/pending never creates a
   * new activation envelope (only identical persisted bytes or park).
   */
  private async resolveActivationOutcome(
    pid: string,
    adapter: SolanaAdapter,
    slotNonce: string,
    activationSignature: string,
    activationRaw: string | null,
    ownerToken: string,
    phase: "after-send" | "recover",
  ): Promise<void> {
    if (phase === "recover") {
      const status = await this.preparedSolanaStatus(adapter, activationSignature);
      if (status === "landed") return;
      if (status === "failed") await this.failActivation(pid, slotNonce, activationSignature, ownerToken);
      if (status === "unreadable" || !activationRaw) {
        await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
        throw new ServiceUnavailableException(
          "The activation outcome is unclear and the request was parked for operator review — no funds moved twice",
        );
      }
      // Proven absent: resend the IDENTICAL persisted activation bytes.
      const resend = (adapter as unknown as { sendRawTransaction?: (raw: string) => Promise<string> })
        .sendRawTransaction;
      if (typeof resend !== "function") {
        await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
        throw new ServiceUnavailableException(
          "The activation outcome is unclear and the request was parked for operator review — no funds moved twice",
        );
      }
      const stillOwned = await this.idempotency.renewSendLease(
        pid,
        slotNonce,
        BROADCAST_CHAIN_SOLANA,
        "withdraw",
        ownerToken,
      );
      if (!stillOwned) throw this.sendOwnershipLost();
      const sent = await resend.call(adapter, activationRaw);
      if (sent && sent !== activationSignature) {
        await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
        throw new ServiceUnavailableException(
          "Recovered activation identity mismatch — parked for operator review",
        );
      }
    }
    const confirmation = await adapter.waitForConfirmation(activationSignature, 8, 1000);
    if (confirmation === "failed") {
      await this.failActivation(pid, slotNonce, activationSignature, ownerToken);
    }
    if (confirmation !== "confirmed") {
      throw new ServiceUnavailableException(
        "Activation is still confirming — check the wallet status before retrying",
      );
    }
  }

  private async parkUnreconciledSolana(
    pid: string,
    slotNonce: string,
    ownerToken: string,
  ): Promise<void> {
    await this.idempotency
      .recordOutcome(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw", "parked-unreconciled", undefined, ownerToken)
      .catch(() => undefined);
  }

  /**
   * N8-A: recover a slot whose exact signed envelope identity was persisted
   * before broadcast. Never signs a new relayer envelope: attach the confirmed
   * identity, resend the IDENTICAL raw bytes, or park durably.
   */
  private async recoverPreparedSolana(
    pid: string,
    adapter: SolanaAdapter,
    accountAddress: string,
    slotNonce: string,
    preparedSignature: string,
    preparedRaw: string | null,
    ownerToken: string,
    networkFee: bigint,
    protocolFee: bigint,
    agent: AgentWithdrawContext | null,
    feePolicyWarning: string | undefined,
    leg: { version: number; bps: number; chainMin: bigint } | null,
  ): Promise<SponsoredWithdrawResult> {
    const base = {
      networkFeeLamports: networkFee.toString(),
      protocolFeeLamports: protocolFee.toString(),
      ...(feePolicyWarning ? { feePolicyWarning } : {}),
    };
    const status = await this.preparedSolanaStatus(adapter, preparedSignature);
    if (status === "landed") {
      await this.idempotency.recordOutcome(
        pid,
        slotNonce,
        BROADCAST_CHAIN_SOLANA,
        "withdraw",
        "resolved-landed",
        preparedSignature,
        ownerToken,
      );
      if (agent) await this.markAgentWithdrawBroadcast(pid, agent, preparedSignature);
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        chain: BROADCAST_CHAIN_SOLANA,
        entryPoint: "withdraw",
        nonce: slotNonce,
        signature: preparedSignature,
      });
      return { signature: preparedSignature, ...base, status: "confirmed" };
    }
    if (status === "failed") {
      await this.idempotency.recordOutcome(
        pid,
        slotNonce,
        BROADCAST_CHAIN_SOLANA,
        "withdraw",
        "failed",
        preparedSignature,
        ownerToken,
      );
      await this.security.log(pid, "withdraw.confirm_failed", {
        entryPoint: "withdraw",
        chain: BROADCAST_CHAIN_SOLANA,
        signature: preparedSignature,
      });
      throw new ServiceUnavailableException(
        "Withdrawal transaction failed on chain — check the wallet status before retrying",
      );
    }
    if (status === "unreadable" || !preparedRaw) {
      await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
      throw new ServiceUnavailableException(
        "The network outcome is unclear and the request was parked for operator review — no funds moved twice",
      );
    }
    const resend = (adapter as unknown as { sendRawTransaction?: (raw: string) => Promise<string> })
      .sendRawTransaction;
    if (typeof resend !== "function") {
      await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
      throw new ServiceUnavailableException(
        "The network outcome is unclear and the request was parked for operator review — no funds moved twice",
      );
    }
    // Proven not observed by signature: resend the SAME signed bytes. The
    // signature is deterministic over those bytes, so this cannot double-spend.
    const stillOwned = await this.idempotency.renewSendLease(
      pid,
      slotNonce,
      BROADCAST_CHAIN_SOLANA,
      "withdraw",
      ownerToken,
    );
    if (!stillOwned) throw this.sendOwnershipLost();
    const sent = await resend.call(adapter, preparedRaw);
    if (sent && sent !== preparedSignature) {
      await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
      throw new ServiceUnavailableException("Recovered transaction identity mismatch — parked for operator review");
    }
    const confirmation = await adapter.waitForConfirmation(preparedSignature, 8, 1000);
    if (confirmation === "failed") {
      await this.idempotency.recordOutcome(
        pid,
        slotNonce,
        BROADCAST_CHAIN_SOLANA,
        "withdraw",
        "failed",
        preparedSignature,
        ownerToken,
      );
      await this.security.log(pid, "withdraw.confirm_failed", {
        entryPoint: "withdraw",
        chain: BROADCAST_CHAIN_SOLANA,
        signature: preparedSignature,
      });
    }
    const confirmed = confirmation === "confirmed";
    const resultStatus: "confirmed" | "pending" = confirmed ? "confirmed" : "pending";
    await this.security.log(pid, "withdraw.submitted", {
      signature: preparedSignature,
      amount: "recovered",
      asset: "unknown",
      networkFee: networkFee.toString(),
      protocolFee: protocolFee.toString(),
      feePolicyVersion: leg?.version,
      recovered: true,
    });
    if (confirmed) {
      await this.idempotency.recordOutcome(
        pid,
        slotNonce,
        BROADCAST_CHAIN_SOLANA,
        "withdraw",
        "confirmed",
        preparedSignature,
        ownerToken,
      );
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        chain: BROADCAST_CHAIN_SOLANA,
        entryPoint: "withdraw",
        nonce: slotNonce,
        signature: preparedSignature,
      });
    }
    if (agent && confirmation !== "failed") await this.markAgentWithdrawBroadcast(pid, agent, preparedSignature);
    if (leg) {
      await this.reconcile(pid, adapter, preparedSignature, networkFee, protocolFee, leg).catch((err) =>
        this.logger.warn(`withdraw reconcile failed for ${preparedSignature}: ${(err as Error).message}`),
      );
    }
    return { signature: preparedSignature, ...base, status: resultStatus };
  }

  /** Lazy pid-solana module (keeps @solana/web3.js out of Jest's transform graph). */
  private get pidSolana() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("@peridotvault/pid-solana") as typeof import("@peridotvault/pid-solana");
  }

  /**
   * Claiming key for PDA derivation (ANT-866 B1 + F1 fix): the key recorded
   * on the chain row at activation-heal time. Falls back to oldest-active
   * only for pre-B1 rows that have never healed (best-effort legacy path).
   * NEVER oldest-active unconditionally: rotation revokes the oldest row and
   * multi-key activation may claim with a newer key — both flip oldest away
   * from the claiming key and would derive an unclaimable PDA (fail-closed
   * on-chain, availability outage off-chain). The claiming key is per-pid
   * (all rows of one identity bind the same key), so any Solana-namespace
   * smart row serves (R3: EVM rows may bind a different key).
   */
  private async derivationAuthority(pid: string): Promise<Uint8Array> {
    const row = await this.prisma.chainAccount.findFirst({
      where: { pid, accountType: ACCOUNT_TYPE_SMART, chain: { namespace: SOLANA_NAMESPACE } },
      orderBy: { createdAt: "asc" },
    });
    if (row?.claimAuthority) return new Uint8Array(row.claimAuthority);
    const oldest = await requireActiveAuthority(this.prisma, pid);
    return coseToCompressedSecp256r1(Buffer.from(oldest.publicKey)) as unknown as Uint8Array;
  }

  private relayer(): Keypair {
    return relayerKeypair(this.pidSolana, this.config);
  }

  /** Parse a user-supplied base-unit amount, mapping garbage to 400 (never 500). */
  private amountOr400(value: string, what: string): bigint {
    if (!/^\d+$/.test(value)) throw new BadRequestException(`${what} must be a positive integer`);
    return BigInt(value);
  }

  /**
   * Quoting leg for one Solana cluster (ANT-743: pure percentage — the
   * fee-policy service supplies version + bps; the minima leg is always 0).
   * Frozen in-code bps apply when the service/row is absent.
   */
  private async solanaFeeLeg(
    selection?: SolanaSelection,
    version?: number,
  ): Promise<{ version: number; bps: number; chainMin: bigint }> {
    const reference = solanaReferenceFor(selection ?? "devnet");
    if (this.fees) {
      if (version === undefined) {
        const m = await this.fees.minFeeFor("solana", reference);
        return { version: m.version, bps: m.bps, chainMin: 0n };
      }
      const leg = await this.fees.minFeeForVersion("solana", reference, version).catch(() => undefined);
      if (leg) return { version, bps: leg.bps, chainMin: 0n };
    }
    const v = version ?? this.policyVersion();
    return { version: v, bps: protocolFeeBps(v), chainMin: 0n };
  }

  /**
   * Submit-time version gate (spec §4.3, NFR-6/AC-11): the active version and
   * one version back are accepted (older with a warning); anything older is
   * StaleQuote (410), anything unknown is UnknownFeePolicy (400). Without
   * the fee service the frozen exact-match rule applies (previous behavior).
   */
  private async gateSubmitVersion(
    pid: string,
    entryPoint: SponsoredEntryPoint,
    nonce: string,
    submitted: number,
  ): Promise<string | undefined> {
    if (!this.fees) {
      if (submitted !== this.policyVersion()) {
        return this.reject(
          pid,
          entryPoint,
          nonce,
          "policy-unknown",
          new BadRequestException({ code: "UnknownFeePolicy", message: "Unsupported fee policy — re-quote and try again" }),
        );
      }
      return undefined;
    }
    const gate = await this.fees.checkSubmitVersion(submitted);
    if (!gate.ok) {
      return this.reject(
        pid,
        entryPoint,
        nonce,
        "policy-unknown",
        gate.status === 410
          ? new GoneException({ code: gate.code, message: gate.message })
          : new BadRequestException({ code: gate.code, message: gate.message }),
      );
    }
    return gate.warning;
  }

  /**
   * Fee-policy v2 quote envelope shared by withdraw + execute quotes.
   * `maxTotalFee` offered defaults to `totalFee`; the client MAY raise it
   * before passkey-signing (drift headroom) — submit enforces the signed bound.
   */
  private quoteEnvelope(
    networkFee: bigint,
    leg: { version: number; bps: number; chainMin: bigint },
    chainTime: number,
    treasury: string,
  ) {
    const platformFee = solanaProtocolFeeOf(networkFee, leg.version);
    const totalFee = networkFee + platformFee;
    const quotedAt = new Date(chainTime * 1000);
    const expiresAt = new Date(quotedAt.getTime() + QUOTE_TTL_SECS * 1000);
    return {
      networkFeeLamports: networkFee.toString(),
      protocolFeeBps: leg.bps,
      feePolicyVersion: leg.version,
      totalFeeLamports: totalFee.toString(),
      chainTime,
      treasury,
      networkFee: networkFee.toString(),
      platformFee: platformFee.toString(),
      protocolFeeLamports: platformFee.toString(),
      totalFee: totalFee.toString(),
      maxTotalFee: totalFee.toString(),
      suggestedMaxTotalFee: totalFee.toString(),
      chainMinBaseUnits: leg.chainMin.toString(),
      quoteId: `q_sol_${chainTime}_${networkFee.toString(36)}`,
      quotedAt: quotedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
  }
  /** Parse a user-supplied base58 address, mapping constructor throws to 400 (never 500). */
  private pubkeyOr400(PublicKeyCtor: new (v: string) => PublicKey, value: string, what: string): PublicKey {
    try {
      return new PublicKeyCtor(value);
    } catch {
      throw new BadRequestException(`${what} is not a valid Solana address`);
    }
  }

  private async adapter(selection?: SolanaSelection): Promise<SolanaAdapter> {
    const [rpcUrl, programId] = await Promise.all([this.chains.solanaRpcUrl(selection), this.chains.solanaProgramId(selection)]);
    return solanaAdapter(this.pidSolana, rpcUrl, programId);
  }

  /**
   * H1.ii: every semantic intent rejection emits intent.rejected with the exact
   * contract keys { chain, entryPoint, cause, nonce } before the error is
   * thrown. Malformed-shape 400s (bad base58, oversize calldata) stay unlogged
   * — they are client bugs, not rejection signals.
   */
  private async reject(
    pid: string,
    entryPoint: SponsoredEntryPoint,
    nonce: string,
    cause: IntentRejectionCause,
    err: Error,
  ): Promise<never> {
    await this.security.log(pid, RelayerH1Events.intentRejected, {
      chain: "solana",
      entryPoint,
      cause,
      nonce,
    });
    throw err;
  }

  /** H1.v: quote drift rejections emit the quoted vs attested pair (base units). */
  private async driftRejected(pid: string, entryPoint: SponsoredEntryPoint, quoted: bigint, attested: bigint): Promise<void> {
    await this.security.log(pid, RelayerH1Events.driftRejected, {
      chain: "solana",
      entryPoint,
      quoted: fmtBaseUnits(quoted),
      attested: fmtBaseUnits(attested),
    });
  }

  /** The identity's smart-account chain row (ownership from token). */
  private async resolveSmart(pid: string): Promise<{ chain: ChainAccount }> {
    const chain = await this.prisma.chainAccount.findFirst({
      where: { pid, accountType: ACCOUNT_TYPE_SMART },
    });
    if (!chain) throw new NotFoundException("Account not found");
    return { chain };
  }

  private async assertActivated(adapter: SolanaAdapter, address: string): Promise<void> {
    if (!(await this.isActivated(adapter, address))) {
      throw new ConflictException("Wallet must be activated before sending");
    }
  }

  /**
   * ANT-729 (WS3): activation probe. `false` routes the caller into the lazy
   * first-action path — it is never a rejection reason for a first action
   * (spec WS1 §3.3, AC-5). `assertActivated` above stays only for call sites
   * that genuinely require a pre-existing account.
   */
  private async isActivated(adapter: SolanaAdapter, address: string): Promise<boolean> {
    try {
      return await adapter.isActivated(address);
    } catch {
      return false;
    }
  }

  /** No-op activation segment for ACTIVE accounts (backward compat — AC-15). */
  private noActivation(): ActivationQuote {
    return {
      required: false,
      includedInTotal: false,
      estimate: "0",
      estimateBasis: "account-active",
      mode: "none",
    };
  }

  /**
   * Agent-payment deposit binding: when the caller supplies the quote's
   * `depositAddress`, resolve it explicitly and require the signed destination
   * to be exactly that account. SPL resolution is fail-closed (only a verified
   * existing token account for the mint); SOL requires equality.
   */
  private async assertDepositTarget(
    adapter: SolanaAdapter,
    dto: { asset: string; to: string; depositAddress?: string },
  ): Promise<void> {
    if (!dto.depositAddress) return;
    if (dto.asset === "SOL") {
      if (dto.depositAddress !== dto.to) {
        throw new BadRequestException("Destination does not match the provider deposit address");
      }
      return;
    }
    const { PublicKey } = this.pidSolana;
    const mint = this.pubkeyOr400(PublicKey, dto.asset, "Asset mint");
    const deposit = this.pubkeyOr400(PublicKey, dto.depositAddress, "Deposit address");
    let resolved: { tokenAccount: { toBase58(): string } };
    try {
      resolved = await adapter.resolveTokenDepositTarget(mint, deposit);
    } catch (err) {
      if ((err as { code?: string } | null)?.code === "deposit_target_unresolved") {
        throw new UnprocessableEntityException({
          code: "DepositTargetUnresolved",
          message: (err as Error).message,
        });
      }
      throw err;
    }
    if (resolved.tokenAccount.toBase58() !== dto.to) {
      throw new BadRequestException("Destination token account does not match the provider deposit address");
    }
  }

  /** Realtime network-cost estimate (no margin — the protocol fee is a separate percentage). */
  private async networkFeeLamports(adapter: SolanaAdapter): Promise<bigint> {
    return adapter.estimateWithdrawFee();
  }

  /** Compute the quote the client signs the policy (not amounts) against. */
  async quote(pid: string, selection?: SolanaSelection): Promise<WithdrawQuote> {
    const adapter = await this.adapter(selection);
    const { chain } = await this.resolveSmart(pid);
    const leg = await this.solanaFeeLeg(selection);
    const chainTime = await adapter.chainTime();
    const solChain = await this.chains.solanaChain(selection).catch(() => undefined);
    const chainEcho = solChain ? { chain: { namespace: "solana" as const, reference: solChain.reference } } : {};
    if (await this.isActivated(adapter, chain.address)) {
      const networkFee = await this.networkFeeLamports(adapter);
      return {
        ...this.quoteEnvelope(networkFee, leg, chainTime, adapter.treasuryAddress().toBase58()),
        activation: this.noActivation(),
        ...chainEcho,
      };
    }
    // ANT-729 (WS3) first action: the quote funds creation — networkFee is the
    // full attested base `rent(80B) + getFeeForMessage(composite)`, quoted
    // under the DB-first leg (pure percentage since ANT-743).
    const [compositeFee, rent] = await Promise.all([
      adapter.estimateCompositeWithdrawFee(),
      adapter.rentExemption(),
    ]);
    const networkFee = compositeFee + rent;
    return {
      ...this.quoteEnvelope(networkFee, leg, chainTime, adapter.treasuryAddress().toBase58()),
      activation: {
        required: true,
        includedInTotal: true,
        estimate: networkFee.toString(),
        estimateBasis: `rent(80B,${rent})+getFeeForMessage(composite-activate_v4+withdraw_sol_v4,${compositeFee})`,
        mode: "svm-composite",
      },
      ...chainEcho,
    };
  }

  /** Decode a client-supplied assertion into adapter wire shape (throws 400 on garbage). */
  private toPasskeyAssertion(a: { id: string; signature: string; authenticatorData: string; clientDataJSON: string }): PasskeyAssertion {
    const { b64urlToBytes } = this.pidSolana;
    return {
      credentialId: a.id,
      signature: b64urlToBytes(a.signature) as unknown as Uint8Array<ArrayBufferLike>,
      authenticatorData: b64urlToBytes(a.authenticatorData) as unknown as Uint8Array<ArrayBufferLike>,
      clientDataJSON: b64urlToBytes(a.clientDataJSON) as unknown as Uint8Array<ArrayBufferLike>,
    };
  }

  /**
   * ANT-729 (WS3): lazy first-action withdraw — `[activate_v4 + spend]` in one
   * atomic tx, with automatic 2-step fallback (relayer-float + claim) when the
   * composite exceeds the packet ceiling. Same 1-click UX either way; the
   * result reports which mode landed (spec WS1 §3.2, AC-3/AC-4).
   *
   * Lenses: checks-effects-interactions (FeeExceedsMax pre-claim, slot claim
   * pre-broadcast); reorg/finality (waitForConfirmation, H2 resolve paths
   * reused); gas (rent 80B basis, composite message fee attested 1:1).
   */
  private async withdrawFirstAction(
    pid: string,
    adapter: SolanaAdapter,
    accountAddress: string,
    chainAccountId: string,
    dto: SponsoredWithdrawDto,
    selection: SolanaSelection | undefined,
    agent: AgentWithdrawContext | null = null,
    bound: BoundWithdraw | null = null,
    active = false,
  ): Promise<SponsoredWithdrawResult> {
    if (!dto.activation) {
      if (bound) throw this.claimBoundError();
      // Fail-closed re-quote — the client must sign the activation leg too.
      // This is lazy routing, NOT an activation gate (AC-5).
      throw new ConflictException(
        "Account is not active yet — re-quote for first action and sign the activation segment",
      );
    }
    const first = dto.activation;

    await this.breaker.requireClosed(BROADCAST_CHAIN_SOLANA, "withdraw");

    const authority = await this.prisma.authority.findFirst({
      where: { pid, credentialId: dto.assertion.id, status: "active" },
    });
    if (!authority) {
      return this.reject(pid, "withdraw", dto.nonce, "unauthorized", new BadRequestException("Unknown or inactive passkey"));
    }
    if (first.assertion.id !== dto.assertion.id) {
      return this.reject(
        pid,
        "withdraw",
        dto.nonce,
        "unauthorized",
        new BadRequestException("Activation and spend must be signed by the same passkey"),
      );
    }

    const amount = this.amountOr400(dto.amount, "Amount");
    if (amount <= 0n) throw new BadRequestException("Amount must be greater than 0");
    // Submit settles under the SIGNED version (NFR-6: active + one-back with a
    // warning via gateSubmitVersion); activation and spend must settle the
    // same version (one intent, one fee leg).
    const feePolicyWarning = await this.gateSubmitVersion(pid, "withdraw", dto.nonce, dto.feePolicyVersion);
    const version = dto.feePolicyVersion;
    if (first.feePolicyVersion !== version) {
      return this.reject(
        pid,
        "withdraw",
        dto.nonce,
        "policy-unknown",
        new BadRequestException("Activation and spend must be quoted under the same fee policy version"),
      );
    }
    const leg = await this.solanaFeeLeg(selection, version);

    const slotHash = this.firstActionWithdrawSlotHash(dto);
    const stableOperation = agent
      ? this.stableWithdrawOperation(agent, dto, slotHash, {
          firstAction: true,
          activationExpiry: first.expiry,
          activationFeePolicyVersion: first.feePolicyVersion,
          activationMaxTotalFeeLamports: first.maxTotalFeeLamports,
        })
      : null;
    const slotNonce = agent ? `agent:${agent.claimId}` : dto.nonce;

    // Nonce starts at 0 for an uninitialized PDA; any other value is stale.
    const chainNonce = await adapter.getNonce(pid, await this.derivationAuthority(pid)).catch(() => 0n);

    // Stale-nonce replay ordering: resolve the identical bound operation's
    // recorded result BEFORE rejecting a consumed nonce.
    if (agent && bound) {
      const replayed = await this.replayBoundWithdraw(pid, adapter, accountAddress, agent, bound, chainNonce, dto);
      if (replayed) {
        return { ...replayed.result, ...(feePolicyWarning ? { feePolicyWarning } : {}) };
      }
    }

    if (BigInt(dto.nonce) !== chainNonce) {
      return this.reject(
        pid,
        "withdraw",
        dto.nonce,
        "stale-nonce",
        new ConflictException("Authorization is stale — please try again (a newer nonce is active)"),
      );
    }
    const chainTime = await adapter.chainTime();
    const expiries = active ? [dto.expiry] : [dto.expiry, first.expiry];
    if (agent) this.assertAgentExpiryBound(agent, chainTime, expiries);
    for (const exp of expiries) {
      if (exp <= chainTime) {
        return this.reject(pid, "withdraw", dto.nonce, "expired", new BadRequestException("Authorization expired — please try again"));
      }
      if (exp - chainTime > MAX_TTL_SECS) {
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "expired",
          new BadRequestException("Authorization lifetime exceeds 600 seconds — re-quote and try again"),
        );
      }
    }

    let networkFee: bigint;
    let protocolFee: bigint;
    let compositeFee = 0n;
    let maxTotalFee: bigint;
    if (bound?.relay) {
      // N7 resume uses ONLY the original persisted relay attestation.
      networkFee = BigInt(bound.relay.networkFeeLamports);
      protocolFee = BigInt(bound.relay.protocolFeeLamports);
      compositeFee = networkFee;
      maxTotalFee = this.amountOr400(dto.maxTotalFeeLamports, "Max total fee");
      if (exceedsMaxTotalFee(networkFee + protocolFee, maxTotalFee)) {
        await this.security.log(pid, "withdraw.max_total_exceeded", {
          firstAction: true,
          totalFee: (networkFee + protocolFee).toString(),
          maxTotalFee: maxTotalFee.toString(),
          networkFee: networkFee.toString(),
          protocolFee: protocolFee.toString(),
          feePolicyVersion: version,
        });
        throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
      }
    } else {
      // Attest the full first-action base: rent(80B) + composite message fee.
      // Drift and maxTotalFee are enforced BEFORE any claim (no half-activated
      // state can burn fee — AC-3; `FeeExceedsMax` pre-claim per §3.2).
      const [compFee, rent] = await Promise.all([
        adapter.estimateCompositeWithdrawFee(),
        adapter.rentExemption(),
      ]);
      compositeFee = compFee;
      networkFee = compFee + rent;
      const quoted = BigInt(dto.quotedNetworkFeeLamports);
      if (exceedsDriftBound(networkFee, quoted)) {
        await this.driftRejected(pid, "withdraw", quoted, networkFee);
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "drift",
          new ConflictException("Network fee moved — re-quote and try again"),
        );
      }
      protocolFee = solanaProtocolFeeOf(networkFee, leg.version);
      const totalFee = networkFee + protocolFee;
      maxTotalFee = this.amountOr400(dto.maxTotalFeeLamports, "Max total fee");
      if (exceedsMaxTotalFee(totalFee, maxTotalFee)) {
        await this.security.log(pid, "withdraw.max_total_exceeded", {
          firstAction: true,
          totalFee: totalFee.toString(),
          maxTotalFee: maxTotalFee.toString(),
          networkFee: networkFee.toString(),
          protocolFee: protocolFee.toString(),
          feePolicyVersion: version,
        });
        throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
      }
    }
    let totalFee = networkFee + protocolFee;

    if (dto.to === accountAddress) {
      return this.reject(
        pid,
        "withdraw",
        dto.nonce,
        "policy-unknown",
        new BadRequestException("Destination cannot be the smart account"),
      );
    }
    // Prefund lives at the PDA pre-activation — same balance math as normal.
    if (dto.asset === "SOL") {
      const smart = BigInt(await adapter.getBalanceOf(accountAddress));
      if (smart < amount + totalFee) {
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "insufficient-funds",
          new BadRequestException(
            `Insufficient balance — need ${amount + totalFee} lamports, have ${smart}`,
          ),
        );
      }
    } else {
      const smartSol = BigInt(await adapter.getBalanceOf(accountAddress));
      if (smartSol < totalFee) {
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "insufficient-funds",
          new BadRequestException(`Insufficient SOL for fee — need ${totalFee} lamports, have ${smartSol}`),
        );
      }
    }

    const relayerBal = await adapter.getBalanceOf(this.relayer().publicKey.toBase58());
    if (BigInt(relayerBal) < compositeFee) {
      await this.security.log(pid, "withdraw.relayer_unfunded", { firstAction: true });
      throw new ServiceUnavailableException(
        "Peridot's fee service is briefly unavailable. No SOL was deducted from your wallet — please try again in a moment.",
      );
    }

    const authorityCompressed = coseToCompressedSecp256r1(Buffer.from(authority.publicKey)) as unknown as Uint8Array<ArrayBufferLike>;
    const spendAssertion = this.toPasskeyAssertion(dto.assertion);
    const activateAssertion = this.toPasskeyAssertion(first.assertion);
    const { PublicKey } = this.pidSolana;
    const activateLeg = {
      feePolicyVersion: version,
      networkFeeLamports: networkFee,
      maxTotalFeeLamports: this.amountOr400(first.maxTotalFeeLamports, "Activation max total fee"),
      expiry: first.expiry,
      assertion: activateAssertion,
    };
    if (exceedsMaxTotalFee(totalFee, activateLeg.maxTotalFeeLamports)) {
      throw new ConflictException("Total fee exceeds your authorized activation maximum — re-quote and try again");
    }

    await this.recheckAgentWithdraw(pid, agent);
    const freshRelay: WithdrawRelay = {
      networkFeeLamports: networkFee.toString(),
      protocolFeeLamports: protocolFee.toString(),
      feePolicyVersion: version,
      chainNonce: chainNonce.toString(),
      ...(slotNonce.startsWith("agent:") ? { slotKey: slotNonce } : {}),
    };
    const admitted =
      agent && stableOperation
        ? await this.admitAgentWithdraw(pid, agent, stableOperation, bound?.relay ?? freshRelay)
        : null;
    if (admitted?.replay && admitted.persistedRelay) {
      networkFee = BigInt(admitted.persistedRelay.networkFeeLamports);
      protocolFee = BigInt(admitted.persistedRelay.protocolFeeLamports);
      totalFee = networkFee + protocolFee;
      if (exceedsMaxTotalFee(totalFee, maxTotalFee)) {
        throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
      }
    }

    const claim = await this.idempotency.claimSlot(pid, slotNonce, BROADCAST_CHAIN_SOLANA, slotHash, "withdraw");
    if (claim.decision === "duplicate" && claim.signature) {
      if (agent) await this.markAgentWithdrawBroadcast(pid, agent, claim.signature);
      return {
        signature: claim.signature,
        networkFeeLamports: networkFee.toString(),
        protocolFeeLamports: protocolFee.toString(),
        status: "confirmed",
        ...(feePolicyWarning ? { feePolicyWarning } : {}),
      };
    }

    // N8: exclusive send lease across the first-action send sequence.
    const ownerToken = randomUUID();
    const lease = await this.idempotency.acquireSendLease(
      pid,
      slotNonce,
      BROADCAST_CHAIN_SOLANA,
      "withdraw",
      ownerToken,
    );
    if (!lease.acquired) {
      if (lease.signature) {
        if (agent) await this.markAgentWithdrawBroadcast(pid, agent, lease.signature);
        return {
          signature: lease.signature,
          networkFeeLamports: networkFee.toString(),
          protocolFeeLamports: protocolFee.toString(),
          status: "confirmed",
          ...(feePolicyWarning ? { feePolicyWarning } : {}),
        };
      }
      throw new ServiceUnavailableException(
        "Withdrawal is already in flight — check the wallet status before retrying",
      );
    }
    const stopHeartbeat = this.idempotency.startSendLeaseHeartbeat(
      pid,
      slotNonce,
      BROADCAST_CHAIN_SOLANA,
      "withdraw",
      ownerToken,
    );
    try {
      // N8-B: always decide from the CURRENT slot snapshot after acquiring
      // ownership, regardless of the earlier claimSlot result.
      const current = await this.idempotency.readSlot(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw");
      if (!current) {
        throw new ServiceUnavailableException("Withdrawal slot is missing — check the wallet status before retrying");
      }
      const plan = planSlotSend(current);
      if (plan.kind === "recorded") {
        if (agent) await this.markAgentWithdrawBroadcast(pid, agent, plan.signature);
        return {
          signature: plan.signature,
          networkFeeLamports: networkFee.toString(),
          protocolFeeLamports: protocolFee.toString(),
          status: this.resultStatusForSlot(plan.status),
          ...(feePolicyWarning ? { feePolicyWarning } : {}),
        };
      }
      if (plan.kind === "refuse") {
        if (plan.reason === "parked") {
          await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
          throw new ServiceUnavailableException(
            "Withdrawal may have been broadcast without a recoverable identity — parked for operator review; no funds moved twice",
          );
        }
        throw new ServiceUnavailableException(
          current.status === "parked-unreadable"
            ? "The network outcome is unclear and the request was parked for operator review — no funds moved twice"
            : "Withdrawal may still be confirming — check the wallet status before retrying",
        );
      }
      if (plan.kind === "recover-prepared") {
        return await this.recoverPreparedSolana(
          pid,
          adapter,
          accountAddress,
          slotNonce,
          plan.preparedSignature,
          plan.preparedRaw,
          ownerToken,
          networkFee,
          protocolFee,
          agent,
          feePolicyWarning,
          leg,
        );
      }

      let activationProven = false;
      if (plan.kind === "recover-activation") {
        // N10: advance to the spend leg ONLY from a proven activation outcome;
        // reuse the exact persisted activation identity (never a new envelope).
        await this.resolveActivationOutcome(
          pid,
          adapter,
          slotNonce,
          plan.activationSignature,
          plan.activationRaw,
          ownerToken,
          "recover",
        );
        activationProven = true;
      }

      const hooks = this.preparedHooks(pid, slotNonce, ownerToken);
      const resolveState = async (): Promise<ChainStateResolution> => {
        const slot = await this.idempotency
          .readSlot(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw")
          .catch(() => null);
        const candidate = slot?.preparedSignature ?? slot?.signature ?? null;
        return this.resolveSvmState(adapter, accountAddress, chainNonce, candidate);
      };
      let mode: Exclude<ActivationMode, "none"> = "svm-fallback-2step";
      let out: { signature: string | null };
      if ((bound && active) || activationProven) {
        // N7: activation already succeeded before interruption. Resume ONLY
        // the originally authorized spend leg under the SAME immutable binding
        // (same slot key/hash, original persisted relay fee) — never re-activate
        // or request fresh signing.
        await this.recheckAgentWithdraw(pid, agent);
        const spendOnly = async (): Promise<{ signature: string; result: null }> => {
          if (dto.asset === "SOL") {
            const sig = await adapter.sponsoredWithdrawSolV4(
              pid,
              authorityCompressed,
              this.pubkeyOr400(PublicKey, dto.to, "Destination"),
              amount,
              version,
              networkFee,
              maxTotalFee,
              chainNonce,
              dto.expiry,
              spendAssertion,
              this.relayer(),
              undefined,
              await this.derivationAuthority(pid),
              hooks,
            );
            return { signature: sig, result: null };
          }
          const mint = this.pubkeyOr400(PublicKey, dto.asset, "Asset mint");
          const sig = await adapter.sponsoredWithdrawTokenV4(
            pid,
            authorityCompressed,
            mint,
            this.pubkeyOr400(PublicKey, dto.to, "Destination"),
            amount,
            version,
            networkFee,
            maxTotalFee,
            chainNonce,
            dto.expiry,
            spendAssertion,
            this.relayer(),
            undefined,
            undefined,
            hooks,
          );
          return { signature: sig, result: null };
        };
        out = await this.idempotency.broadcastWithResolveThenAct({
          pid,
          nonce: slotNonce,
          chain: BROADCAST_CHAIN_SOLANA,
          entryPoint: "withdraw",
          ownerToken,
          broadcast: spendOnly,
          resolveState,
        });
      } else {
        mode = "svm-composite";
        const broadcastComposite = (): Promise<{ signature: string; result: null }> => {
          if (dto.asset === "SOL") {
            return adapter
              .sponsoredActivatePlusWithdrawSolV4(
                pid,
                authorityCompressed,
                activateLeg,
                {
                  destination: this.pubkeyOr400(PublicKey, dto.to, "Destination"),
                  amount,
                  feePolicyVersion: version,
                  networkFeeLamports: networkFee,
                  maxTotalFeeLamports: maxTotalFee,
                  nonce: chainNonce,
                  expiry: dto.expiry,
                  assertion: spendAssertion,
                },
                this.relayer(),
                undefined,
                hooks,
              )
              .then((sig) => ({ signature: sig, result: null }));
          }
          const mint = this.pubkeyOr400(PublicKey, dto.asset, "Asset mint");
          return adapter
            .tokenAta(pid, authorityCompressed, mint)
            .then((ata) =>
              adapter.sponsoredActivatePlusWithdrawTokenV4(
                pid,
                authorityCompressed,
                activateLeg,
                {
                  mint,
                  destinationAta: this.pubkeyOr400(PublicKey, dto.to, "Destination"),
                  amount,
                  feePolicyVersion: version,
                  networkFeeLamports: networkFee,
                  maxTotalFeeLamports: maxTotalFee,
                  nonce: chainNonce,
                  expiry: dto.expiry,
                  assertion: spendAssertion,
                },
                this.relayer(),
                undefined,
                hooks,
              ),
            )
            .then((sig) => ({ signature: sig, result: null }));
        };

        try {
          out = await this.idempotency.broadcastWithResolveThenAct({
            pid,
            nonce: slotNonce,
            chain: BROADCAST_CHAIN_SOLANA,
            entryPoint: "withdraw",
            ownerToken,
            broadcast: broadcastComposite,
            resolveState,
          });
        } catch (err) {
          // TxTooLarge ⇒ automatic 2-step fallback, identical UX (AC-4).
          if (!(err instanceof Error) || !/TxTooLarge/.test(err.message)) throw err;
          mode = "svm-fallback-2step";
          await this.security.log(pid, "withdraw.first_action_fallback", { reason: "tx-too-large", mode });
          const relayer = this.relayer();
          await this.recheckAgentWithdraw(pid, agent);
          // N10: enter the owner-fenced durable activation leg BEFORE signing
          // or broadcasting; a lost owner cannot start or send activation.
          const activationStarted = await this.idempotency.markActivationStarted(
            pid,
            slotNonce,
            BROADCAST_CHAIN_SOLANA,
            "withdraw",
            ownerToken,
          );
          if (!activationStarted) throw this.sendOwnershipLost();
          const activationCapture: { prepared: PreparedTx | null } = { prepared: null };
          const returnedActivationSignature = await adapter.activateV4(
            pid,
            authorityCompressed,
            version,
            networkFee,
            activateLeg.maxTotalFeeLamports,
            first.expiry,
            relayer,
            undefined,
            activateAssertion,
            this.preparedActivationHooks(pid, slotNonce, ownerToken, (prepared) => {
              activationCapture.prepared = prepared;
            }),
          );
          const persistedActivation = activationCapture.prepared as PreparedTx | null;
          if (!persistedActivation) {
            await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
            throw new ServiceUnavailableException(
              "Activation was sent without a persisted identity — parked for operator review; no funds moved twice",
            );
          }
          if (returnedActivationSignature && returnedActivationSignature !== persistedActivation.signature) {
            await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
            throw new ServiceUnavailableException("Activation identity mismatch — parked for operator review");
          }
          await this.resolveActivationOutcome(
            pid,
            adapter,
            slotNonce,
            persistedActivation.signature,
            persistedActivation.raw,
            ownerToken,
            "after-send",
          );
          const fallbackSpend = async (): Promise<{ signature: string; result: null }> => {
            if (dto.asset === "SOL") {
              return adapter
                .sponsoredWithdrawSolV4(
                  pid, authorityCompressed,
                  this.pubkeyOr400(PublicKey, dto.to, "Destination"),
                  amount, version, networkFee, maxTotalFee, chainNonce, dto.expiry, spendAssertion, relayer, undefined,
                  await this.derivationAuthority(pid),
                  hooks,
                )
                .then((sig) => ({ signature: sig, result: null }));
            }
            return adapter
              .sponsoredWithdrawTokenV4(
                pid, authorityCompressed,
                this.pubkeyOr400(PublicKey, dto.asset, "Asset mint"),
                this.pubkeyOr400(PublicKey, dto.to, "Destination"),
                amount, version, networkFee, maxTotalFee, chainNonce, dto.expiry, spendAssertion, relayer, undefined,
                undefined, hooks,
              )
              .then((sig) => ({ signature: sig, result: null }));
          };
          await this.recheckAgentWithdraw(pid, agent);
          out = await this.idempotency.broadcastWithResolveThenAct({
            pid,
            nonce: slotNonce,
            chain: BROADCAST_CHAIN_SOLANA,
            entryPoint: "withdraw",
            ownerToken,
            broadcast: fallbackSpend,
            resolveState,
          });
        }
      }

      const signature = out.signature;
      if (!signature) {
        await this.security.log(pid, RelayerH1Events.resolveLanded, {
          entryPoint: "withdraw",
          chain: BROADCAST_CHAIN_SOLANA,
          nonce: dto.nonce,
          unattributed: true,
        });
        throw new ServiceUnavailableException(
          "The withdrawal landed but its receipt is unreadable — support has been alerted, please check your balance before retrying",
        );
      }
      await this.markAgentWithdrawBroadcast(pid, agent, signature);

      const confirmation = await adapter.waitForConfirmation(signature, 8, 1000);
      if (confirmation === "failed") {
        await this.idempotency.recordOutcome(
          pid,
          slotNonce,
          BROADCAST_CHAIN_SOLANA,
          "withdraw",
          "failed",
          signature,
          ownerToken,
        );
        await this.security.log(pid, "withdraw.confirm_failed", { entryPoint: "withdraw", chain: BROADCAST_CHAIN_SOLANA, signature, firstAction: true, mode });
      }
      const status = confirmation === "confirmed" ? "confirmed" : "pending";
      await this.security.log(pid, "withdraw.submitted", {
        signature,
        amount: amount.toString(),
        asset: dto.asset,
        networkFee: networkFee.toString(),
        protocolFee: protocolFee.toString(),
        feePolicyVersion: version,
        firstAction: true,
        mode,
      });
      if (status === "confirmed") {
        await this.idempotency.recordOutcome(
          pid,
          slotNonce,
          BROADCAST_CHAIN_SOLANA,
          "withdraw",
          "confirmed",
          signature,
          ownerToken,
        );
        await this.security.log(pid, RelayerH1Events.resolveLanded, {
          chain: BROADCAST_CHAIN_SOLANA,
          entryPoint: "withdraw",
          nonce: dto.nonce,
          signature,
        });
      }
      await this.reconcile(pid, adapter, signature, networkFee, protocolFee, leg).catch((err) =>
        this.logger.warn(`withdraw reconcile failed for ${signature}: ${(err as Error).message}`),
      );
      return {
        signature,
        networkFeeLamports: networkFee.toString(),
        protocolFeeLamports: protocolFee.toString(),
        status,
        activation: { mode },
        ...(feePolicyWarning ? { feePolicyWarning } : {}),
      };
    } finally {
      stopHeartbeat();
      await this.idempotency
        .releaseSendLease(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw", ownerToken)
        .catch(() => undefined);
    }
  }

  /**
   * Agent-payment binding for a Solana smart-account withdrawal: shared live
   * pre-dispatch check + frozen plan match. Claim/recheck/mark happen around
   * the broadcast below.
   */
  private async precheckAgentWithdraw(
    pid: string,
    chainAccountId: string,
    selection: SolanaSelection | undefined,
    dto: {
      asset: string;
      to: string;
      depositAddress?: string;
      amount: string;
      agentPaymentIntentId?: string;
      agentPaymentVersion?: number;
      agentPaymentClaimId?: string;
    },
  ): Promise<AgentWithdrawContext | null> {
    if (!dto.agentPaymentIntentId) return null;
    if (!dto.agentPaymentClaimId) {
      throw new ConflictException({
        code: "conflict",
        reason: "dispatch_required",
        message: "Payment dispatch must be claimed before signing — nothing was signed or sent.",
      });
    }
    if (!Number.isInteger(dto.agentPaymentVersion) || (dto.agentPaymentVersion as number) < 1) {
      throw new BadRequestException("Payment version is required for bound funding");
    }
    const solChain = await this.chains.solanaChain(selection).catch(() => undefined);
    let checked: { intent: { id: string; version?: number }; plan: AgentPaymentFundingPlan; deadlineMs: number };
    try {
      checked = await this.agentPayments.precheck({
        pid,
        intentId: dto.agentPaymentIntentId,
        version: dto.agentPaymentVersion,
        claimId: dto.agentPaymentClaimId,
        sourceAccountId: chainAccountId,
        // Bound agent withdrawals verify the operation identity at admission
        // (identical signed operation replays; a different one conflicts).
        allowBound: true,
        ...(solChain ? { chain: `solana:${solChain.reference}` } : {}),
      });
    } catch (err) {
      throw toNestAgentPaymentError(err);
    }
    const plan = checked.plan;
    if (!plan.sourceChain.startsWith("solana:")) {
      throw new UnprocessableEntityException({
        code: "capability_error",
        reason: "funding_plan_mismatch",
        message: "Payment source chain does not match this Solana withdrawal",
      });
    }
    if (!/^\d+$/.test(dto.amount)) {
      throw new BadRequestException("Amount must be lamports (positive integer)");
    }
    if (!/^\d+$/.test(plan.sourceAmount) || BigInt(plan.sourceAmount) <= 0n) {
      throw new UnprocessableEntityException({
        code: "capability_error",
        reason: "funding_plan_mismatch",
        message: "Payment source amount is invalid",
      });
    }
    if (BigInt(dto.amount) !== BigInt(plan.sourceAmount)) {
      throw new UnprocessableEntityException({
        code: "capability_error",
        reason: "funding_plan_mismatch",
        message: "Withdrawal amount does not match the approved payment plan",
      });
    }
    const part = plan.sourceAsset.slice(plan.sourceAsset.indexOf("/") + 1).toLowerCase();
    const assetMatches =
      dto.asset === "SOL"
        ? /^(sol|native)$/.test(part) || part === "slip44:501"
        : part === dto.asset.toLowerCase() || part.endsWith(`:${dto.asset.toLowerCase()}`);
    if (!assetMatches) {
      throw new UnprocessableEntityException({
        code: "capability_error",
        reason: "funding_plan_mismatch",
        message: "Withdrawal asset does not match the approved payment plan",
      });
    }
    if (dto.asset === "SOL") {
      if (dto.to !== plan.depositAddress) {
        throw new UnprocessableEntityException({
          code: "capability_error",
          reason: "funding_plan_mismatch",
          message: "Withdrawal destination does not match the approved deposit address",
        });
      }
    } else if (!dto.depositAddress || dto.depositAddress !== plan.depositAddress) {
      throw new UnprocessableEntityException({
        code: "capability_error",
        reason: "funding_plan_mismatch",
        message: "Provider deposit address does not match the approved payment plan",
      });
    }
    return {
      intentId: checked.intent.id,
      version: dto.agentPaymentVersion as number,
      plan,
      deadlineMs: checked.deadlineMs,
      claimId: dto.agentPaymentClaimId,
      claimedVersion: checked.intent.version ?? (dto.agentPaymentVersion as number),
    };
  }

  private assertAgentExpiryBound(agent: AgentWithdrawContext, chainTime: number, expiries: number[]): void {
    const bound = this.agentPayments.chainExpiryBound(agent.deadlineMs);
    if (bound <= chainTime) {
      throw new ConflictException({
        code: "conflict",
        reason: "fresh_review_required",
        message: "Payment deadline is too close to sign safely — review and approve again",
      });
    }
    for (const exp of expiries) {
      if (exp > bound) {
        throw new ConflictException({
          code: "conflict",
          reason: "deadline_exceeds_payment",
          message: "Authorization deadline exceeds the payment deadline — re-quote and sign again",
        });
      }
    }
  }

  private async recheckAgentWithdraw(pid: string, agent: AgentWithdrawContext | null): Promise<void> {
    if (!agent?.claimId) return;
    try {
      await this.agentPayments.recheck({ pid, intentId: agent.intentId, claimId: agent.claimId });
    } catch (err) {
      throw toNestAgentPaymentError(err);
    }
  }

  private claimBoundError(): ConflictException {
    return new ConflictException({
      code: "conflict",
      reason: "claim_bound",
      message: "Payment dispatch claim is already bound to a different signed operation — recover the original operation",
    });
  }

  private activeWithdrawSlotHash(dto: SponsoredWithdrawDto): string {
    return this.intentHash("withdraw", dto.assertion.signature, [
      dto.asset,
      dto.to,
      dto.amount,
      dto.nonce,
      dto.expiry,
      dto.feePolicyVersion,
    ]);
  }

  private firstActionWithdrawSlotHash(dto: SponsoredWithdrawDto): string {
    return this.intentHash("withdraw", dto.assertion.signature, [
      dto.asset,
      dto.to,
      dto.amount,
      dto.nonce,
      dto.expiry,
      dto.feePolicyVersion,
      "first-action",
      dto.activation!.assertion.signature,
    ]);
  }

  private stableWithdrawOperation(
    agent: AgentWithdrawContext,
    dto: SponsoredWithdrawDto,
    slotHash: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      kind: "solana_withdraw",
      chain: agent.plan.sourceChain,
      asset: dto.asset,
      to: dto.to,
      depositAddress: dto.depositAddress ?? null,
      amount: dto.amount,
      nonce: dto.nonce,
      expiry: dto.expiry,
      feePolicyVersion: dto.feePolicyVersion,
      maxTotalFeeLamports: dto.maxTotalFeeLamports,
      slotHash,
      ...extra,
    };
  }

  /** N6/N7: persisted original relay attestation/fees (immutable retry params). */
  private readWithdrawRelay(operation: unknown): WithdrawRelay | null {
    if (!operation || typeof operation !== "object") return null;
    const relay = (operation as { relay?: unknown }).relay;
    if (!relay || typeof relay !== "object") return null;
    const r = relay as Record<string, unknown>;
    if (typeof r.networkFeeLamports !== "string" || !/^\d+$/.test(r.networkFeeLamports)) return null;
    if (typeof r.protocolFeeLamports !== "string" || !/^\d+$/.test(r.protocolFeeLamports)) return null;
    if (typeof r.feePolicyVersion !== "number") return null;
    if (typeof r.chainNonce !== "string" || !/^\d+$/.test(r.chainNonce)) return null;
    return {
      networkFeeLamports: r.networkFeeLamports,
      protocolFeeLamports: r.protocolFeeLamports,
      feePolicyVersion: r.feePolicyVersion,
      chainNonce: r.chainNonce,
      ...(typeof r.slotKey === "string" ? { slotKey: r.slotKey } : {}),
    };
  }

  /**
   * N6/N7: resolve the persisted bound operation descriptor BEFORE deriving a
   * fresh identity/routing. Identical signed retries validate the persisted
   * activation descriptor and operation hash; genuinely different operations
   * still conflict `claim_bound`.
   */
  private async findBoundAgentWithdraw(
    pid: string,
    agent: AgentWithdrawContext | null,
    dto: SponsoredWithdrawDto,
  ): Promise<BoundWithdraw | null> {
    if (!agent?.claimId) return null;
    let found: Awaited<ReturnType<AgentPaymentDispatchGate["findBoundOperation"]>>;
    try {
      found = await this.agentPayments.findBoundOperation({
        pid,
        intentId: agent.intentId,
        claimId: agent.claimId,
      });
    } catch (err) {
      throw toNestAgentPaymentError(err);
    }
    if (!found) return null;
    const op = found.operation;
    if (!op || typeof op !== "object" || Array.isArray(op) || (op as Record<string, unknown>).kind !== "solana_withdraw") {
      throw this.claimBoundError();
    }
    const record = op as Record<string, unknown>;
    const firstAction = record.firstAction === true;
    if (firstAction) {
      const act = dto.activation;
      if (!act) throw this.claimBoundError();
      if (
        record.activationExpiry !== act.expiry ||
        record.activationFeePolicyVersion !== act.feePolicyVersion ||
        record.activationMaxTotalFeeLamports !== act.maxTotalFeeLamports
      ) {
        throw this.claimBoundError();
      }
    }
    const slotHash = firstAction ? this.firstActionWithdrawSlotHash(dto) : this.activeWithdrawSlotHash(dto);
    const stable = this.stableWithdrawOperation(
      agent,
      dto,
      slotHash,
      firstAction
        ? {
            firstAction: true,
            activationExpiry: dto.activation!.expiry,
            activationFeePolicyVersion: dto.activation!.feePolicyVersion,
            activationMaxTotalFeeLamports: dto.activation!.maxTotalFeeLamports,
          }
        : {},
    );
    if (boundOperationHash(["solana_withdraw_v1", stable]) !== found.operationHash) {
      throw this.claimBoundError();
    }
    return {
      operationHash: found.operationHash,
      operation: record,
      firstAction,
      chainTxHash: found.chainTxHash,
      signedOperationRef: found.signedOperationRef,
      slotHash,
      relay: this.readWithdrawRelay(record),
    };
  }

  private boundWithdrawResult(
    signature: string,
    networkFee: bigint,
    protocolFee: bigint,
    extra: Record<string, unknown> = {},
  ): SponsoredWithdrawResult {
    return {
      signature,
      networkFeeLamports: networkFee.toString(),
      protocolFeeLamports: protocolFee.toString(),
      status: "confirmed",
      ...extra,
    };
  }

  /**
   * Stale-nonce replay ordering: looks up the identical bound operation's
   * recorded signature/landing BEFORE any stale-nonce rejection. Returns null
   * only when no replay evidence exists (caller then applies normal checks).
   */
  private async replayBoundWithdraw(
    pid: string,
    adapter: SolanaAdapter,
    accountAddress: string,
    agent: AgentWithdrawContext,
    bound: BoundWithdraw,
    chainNonce: bigint,
    dto: SponsoredWithdrawDto,
  ): Promise<{ signature: string; result: SponsoredWithdrawResult } | null> {
    const networkFee = bound.relay ? BigInt(bound.relay.networkFeeLamports) : 0n;
    const protocolFee = bound.relay ? BigInt(bound.relay.protocolFeeLamports) : 0n;
    const recorded =
      bound.chainTxHash ??
      (bound.signedOperationRef?.startsWith("solana:")
        ? bound.signedOperationRef.slice("solana:".length)
        : null);
    if (recorded) {
      return {
        signature: recorded,
        result: this.boundWithdrawResult(recorded, networkFee, protocolFee),
      };
    }
    const slotNonce = `agent:${agent.claimId}`;
    const slot = await this.idempotency
      .readSlot(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw")
      .catch(() => null);
    if (slot?.signature) {
      await this.markAgentWithdrawBroadcast(pid, agent, slot.signature);
      return {
        signature: slot.signature,
        result: this.boundWithdrawResult(slot.signature, networkFee, protocolFee),
      };
    }
    if (slot && BigInt(dto.nonce) !== chainNonce) {
      // N9: the nonce is consumed, but ONLY an exact persisted identity that is
      // confirmed on chain may be attached. Never infer from generic account
      // history (later incoming transfer / different op / history window).
      const prepared = slot.preparedSignature;
      if (prepared) {
        const status = await this.preparedSolanaStatus(adapter, prepared);
        if (status === "landed") {
          // Exact persisted identity confirmed on chain: CAS-record + attach
          // (never overwrites a successor's recorded signature/state).
          await this.idempotency
            .recordExactLanded(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw", prepared)
            .catch(() => false);
          await this.markAgentWithdrawBroadcast(pid, agent, prepared);
          return {
            signature: prepared,
            result: this.boundWithdrawResult(prepared, networkFee, protocolFee),
          };
        }
        await this.security.log(pid, RelayerH1Events.resolveLanded, {
          entryPoint: "withdraw",
          chain: BROADCAST_CHAIN_SOLANA,
          nonce: slotNonce,
          signature: prepared,
          unattributed: true,
        });
        throw new ServiceUnavailableException(
          "The transaction nonce is consumed but the signed transaction could not be attributed on chain — awaiting reconciliation; no receipt was attached",
        );
      }
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        entryPoint: "withdraw",
        chain: BROADCAST_CHAIN_SOLANA,
        nonce: slotNonce,
        unattributed: true,
      });
      throw new ServiceUnavailableException(
        "The transaction nonce is consumed but no matching signed transaction identity exists — awaiting reconciliation; no receipt was attached",
      );
    }
    return null;
  }

  /**
   * N2/N3/N7: atomically bind the claim to this exact signed withdraw
   * operation (stable identity only — never the mutable relay fee attestation
   * in the hash) and record send admission before any broadcast. The persisted
   * descriptor keeps the original relay fees/parameters for recovery.
   */
  private async admitAgentWithdraw(
    pid: string,
    agent: AgentWithdrawContext | null,
    stableOperation: Record<string, unknown>,
    relay: WithdrawRelay | null,
  ): Promise<{ operationHash: string; replay: boolean; persistedRelay: WithdrawRelay | null } | null> {
    if (!agent?.claimId) return null;
    const operationHash = boundOperationHash(["solana_withdraw_v1", stableOperation]);
    const operation = relay ? { ...stableOperation, relay } : stableOperation;
    try {
      const admitted = (await this.agentPayments.admitOperation({
        pid,
        intentId: agent.intentId,
        claimId: agent.claimId,
        expectedVersion: agent.claimedVersion,
        operationHash,
        operation: operation as unknown as Prisma.InputJsonValue,
      })) as { replay?: boolean; attempt?: { boundOperation?: unknown } } | undefined;
      return {
        operationHash,
        replay: Boolean(admitted?.replay),
        persistedRelay: this.readWithdrawRelay(admitted?.attempt?.boundOperation),
      };
    } catch (err) {
      throw toNestAgentPaymentError(err);
    }
  }

  private async markAgentWithdrawBroadcast(
    pid: string,
    agent: AgentWithdrawContext | null,
    signature: string,
  ): Promise<void> {
    if (!agent?.claimId || !agent.claimedVersion) return;
    // H2.2: a failed attach is logged (never silently swallowed); the wallet
    // receives the signature and durably retries POST /:id/submission.
    await this.agentPayments
      .markBroadcast({
        pid,
        intentId: agent.intentId,
        claimId: agent.claimId,
        expectedVersion: agent.claimedVersion,
        chainTxHash: signature,
        signedOperationRef: `solana:${signature}`,
        now: new Date(),
      })
      .catch((err) =>
        this.logger.error(
          `agent payment broadcast attach failed for ${signature} (wallet must retry submission): ${(err as Error).message}`,
        ),
      );
  }

  async withdraw(
    pid: string,
    dto: SponsoredWithdrawDto,
    selection?: SolanaSelection,
  ): Promise<SponsoredWithdrawResult> {
    const adapter = await this.adapter(selection);
    const { chain } = await this.resolveSmart(pid);
    const agent = await this.precheckAgentWithdraw(pid, chain.id, selection, dto);
    await this.assertDepositTarget(adapter, dto);
    const bound = await this.findBoundAgentWithdraw(pid, agent, dto);
    const active = await this.isActivated(adapter, chain.address);
    // N7: routing comes from the persisted bound operation kind, never from
    // the account's current activation state.
    if (bound) {
      return bound.firstAction
        ? this.withdrawFirstAction(pid, adapter, chain.address, chain.id, dto, selection, agent, bound, active)
        : this.withdrawActive(pid, adapter, chain, dto, selection, agent, bound);
    }
    if (!active) {
      return this.withdrawFirstAction(pid, adapter, chain.address, chain.id, dto, selection, agent, null, false);
    }
    return this.withdrawActive(pid, adapter, chain, dto, selection, agent, null);
  }

  private async withdrawActive(
    pid: string,
    adapter: SolanaAdapter,
    chain: { id: string; address: string },
    dto: SponsoredWithdrawDto,
    selection: SolanaSelection | undefined,
    agent: AgentWithdrawContext | null,
    bound: BoundWithdraw | null,
  ): Promise<SponsoredWithdrawResult> {
    // H3: fail-closed while the per-chain spend-rate breaker is open.
    await this.breaker.requireClosed(BROADCAST_CHAIN_SOLANA, "withdraw");

    // The asserting credential must be one of this wallet's active passkeys.
    const authority = await this.prisma.authority.findFirst({
      where: { pid, credentialId: dto.assertion.id, status: "active" },
    });
    if (!authority) {
      return this.reject(pid, "withdraw", dto.nonce, "unauthorized", new BadRequestException("Unknown or inactive passkey"));
    }

    const amount = BigInt(dto.amount);
    if (amount <= 0n) throw new BadRequestException("Amount must be greater than 0");
    // Submit settles under the SIGNED version (v1 traffic keeps v1 math).
    const feePolicyWarning = await this.gateSubmitVersion(pid, "withdraw", dto.nonce, dto.feePolicyVersion);
    const version = dto.feePolicyVersion;
    const leg = await this.solanaFeeLeg(selection, version);

    const slotHash = this.activeWithdrawSlotHash(dto);
    const stableOperation = agent ? this.stableWithdrawOperation(agent, dto, slotHash) : null;
    const slotNonce = agent ? `agent:${agent.claimId}` : dto.nonce;

    const chainNonce = BigInt(await adapter.getNonce(pid, await this.derivationAuthority(pid)));

    // Stale-nonce replay ordering: resolve the identical bound operation's
    // recorded result BEFORE rejecting a consumed nonce.
    if (agent && bound) {
      const replayed = await this.replayBoundWithdraw(pid, adapter, chain.address, agent, bound, chainNonce, dto);
      if (replayed) {
        return { ...replayed.result, ...(feePolicyWarning ? { feePolicyWarning } : {}) };
      }
    }

    // Stale-nonce / expired / over-TTL rejections happen before broadcast.
    if (BigInt(dto.nonce) !== chainNonce) {
      return this.reject(
        pid,
        "withdraw",
        dto.nonce,
        "stale-nonce",
        new ConflictException("Authorization is stale — please try again (a newer nonce is active)"),
      );
    }
    const chainTime = await adapter.chainTime();
    if (agent) this.assertAgentExpiryBound(agent, chainTime, [dto.expiry]);
    if (dto.expiry <= chainTime) {
      return this.reject(pid, "withdraw", dto.nonce, "expired", new BadRequestException("Authorization expired — please try again"));
    }
    if (dto.expiry - chainTime > MAX_TTL_SECS) {
      return this.reject(
        pid,
        "withdraw",
        dto.nonce,
        "expired",
        new BadRequestException("Authorization lifetime exceeds 600 seconds — re-quote and try again"),
      );
    }

    // Attest the realtime network fee at submit time; fail closed when it drifted
    // beyond 120% of what the client quoted against. A bound retry resumes with
    // the ORIGINAL persisted relay attestation (never a fresh fee).
    const quoted = BigInt(dto.quotedNetworkFeeLamports);
    let networkFee: bigint;
    let protocolFee: bigint;
    if (bound?.relay) {
      networkFee = BigInt(bound.relay.networkFeeLamports);
      protocolFee = BigInt(bound.relay.protocolFeeLamports);
    } else {
      networkFee = await this.networkFeeLamports(adapter);
      if (exceedsDriftBound(networkFee, quoted)) {
        await this.driftRejected(pid, "withdraw", quoted, networkFee);
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "drift",
          new ConflictException("Network fee moved — re-quote and try again"),
        );
      }
      protocolFee = solanaProtocolFeeOf(networkFee, leg.version);
    }
    let totalFee = networkFee + protocolFee;

    // V4 user bound (spec B5/B-AC5): the passkey-signed authorization carries
    // `maxTotalFee`; the backend enforces `totalFee ≤ maxTotalFee` pre-broadcast
    // (fail-closed re-quote). The on-chain V4 program enforces the same bound.
    // V3 is closed for new intents (ANT-800) — the frozen on-chain entrypoints
    // settle in-flight signatures only; this path broadcasts V4 exclusively.
    const maxTotalFee = this.amountOr400(dto.maxTotalFeeLamports, "Max total fee");
    if (exceedsMaxTotalFee(totalFee, maxTotalFee)) {
      await this.security.log(pid, "withdraw.max_total_exceeded", {
        totalFee: totalFee.toString(),
        maxTotalFee: maxTotalFee.toString(),
        networkFee: networkFee.toString(),
        protocolFee: protocolFee.toString(),
        feePolicyVersion: version,
      });
      throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
    }

    if (dto.to === chain.address) {
      return this.reject(
        pid,
        "withdraw",
        dto.nonce,
        "policy-unknown",
        new BadRequestException("Destination cannot be the smart account"),
      );
    }
    if (dto.asset === "SOL") {
      const smart = BigInt(await adapter.getBalanceOf(chain.address));
      if (smart < amount + totalFee) {
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "insufficient-funds",
          new BadRequestException(
            `Insufficient balance — need ${amount + totalFee} lamports, have ${smart}`,
          ),
        );
      }
    } else {
      const { PublicKey } = this.pidSolana;
      const mint = this.pubkeyOr400(PublicKey, dto.asset, "Asset mint");
      const sourceAta = await adapter.tokenAta(pid, await this.derivationAuthority(pid), mint);
      const balances = await adapter.getTokenBalancesOf(sourceAta.toBase58()).catch(() => []);
      const row = balances.find((b) => b.mint === mint.toBase58());
      if (!row || BigInt(row.amount) < amount) {
        return this.reject(pid, "withdraw", dto.nonce, "insufficient-funds", new BadRequestException("Insufficient token balance"));
      }
      const smartSol = BigInt(await adapter.getBalanceOf(chain.address));
      if (smartSol < totalFee) {
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "insufficient-funds",
          new BadRequestException(`Insufficient SOL for fee — need ${totalFee} lamports, have ${smartSol}`),
        );
      }
    }

    // Relayer float pre-check (same fail-fast as activation).
    const relayerBal = await adapter.getBalanceOf(this.relayer().publicKey.toBase58());
    const feeForTx = await adapter.estimateWithdrawFee().catch(() => 5000n);
    if (BigInt(relayerBal) < feeForTx) {
      // Service outage, not an intent rejection: no intent.rejected row (the
      // H1.ii cause set is closed and has no service-side cause).
      await this.security.log(pid, "withdraw.relayer_unfunded", {});
      throw new ServiceUnavailableException(
        "Peridot's fee service is briefly unavailable. No SOL was deducted from your wallet — please try again in a moment.",
      );
    }

    const authorityCompressed = coseToCompressedSecp256r1(Buffer.from(authority.publicKey)) as unknown as Uint8Array<ArrayBufferLike>;
    const { b64urlToBytes } = this.pidSolana;
    const assertion: PasskeyAssertion = {
      credentialId: dto.assertion.id,
      signature: b64urlToBytes(dto.assertion.signature) as unknown as Uint8Array<ArrayBufferLike>,
      authenticatorData: b64urlToBytes(dto.assertion.authenticatorData) as unknown as Uint8Array<ArrayBufferLike>,
      clientDataJSON: b64urlToBytes(dto.assertion.clientDataJSON) as unknown as Uint8Array<ArrayBufferLike>,
    };

    const { PublicKey } = this.pidSolana;
    const nonce = chainNonce;
    const expiry = dto.expiry;

    // Deterministic pre-broadcast token-account check (before admission so a
    // refused setup never binds the claim).
    if (dto.asset !== "SOL") {
      const { PublicKey: TokenPublicKey } = this.pidSolana;
      const tokenMint = this.pubkeyOr400(TokenPublicKey, dto.asset, "Asset mint");
      const tokenSourceAta = await adapter.tokenAta(pid, await this.derivationAuthority(pid), tokenMint);
      if (!(await adapter.hasAccount(tokenSourceAta.toBase58()))) {
        return this.reject(
          pid,
          "withdraw",
          dto.nonce,
          "policy-unknown",
          new BadRequestException("Token account is not registered on this wallet yet"),
        );
      }
    }

    await this.recheckAgentWithdraw(pid, agent);
    const freshRelay: WithdrawRelay = {
      networkFeeLamports: networkFee.toString(),
      protocolFeeLamports: protocolFee.toString(),
      feePolicyVersion: version,
      chainNonce: chainNonce.toString(),
      ...(slotNonce.startsWith("agent:") ? { slotKey: slotNonce } : {}),
    };
    const admitted =
      agent && stableOperation
        ? await this.admitAgentWithdraw(pid, agent, stableOperation, bound?.relay ?? freshRelay)
        : null;
    if (admitted?.replay && admitted.persistedRelay) {
      // Resume the winner's original persisted relay attestation.
      networkFee = BigInt(admitted.persistedRelay.networkFeeLamports);
      protocolFee = BigInt(admitted.persistedRelay.protocolFeeLamports);
      totalFee = networkFee + protocolFee;
      if (exceedsMaxTotalFee(totalFee, maxTotalFee)) {
        throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
      }
    }

    // H2: claim the (pid, nonce, chain) slot. Same-signed-intent retries return
    // the recorded signature with no new broadcast. Agent-bound withdrawals key
    // the slot on the claim binding (N2).
    const claim = await this.idempotency.claimSlot(pid, slotNonce, BROADCAST_CHAIN_SOLANA, slotHash, "withdraw");
    if (claim.decision === "duplicate" && claim.signature) {
      if (agent) await this.markAgentWithdrawBroadcast(pid, agent, claim.signature);
      return this.boundWithdrawResult(
        claim.signature,
        networkFee,
        protocolFee,
        feePolicyWarning ? { feePolicyWarning } : {},
      );
    }

    // N8: exclusive send lease — concurrent identical callers never both
    // broadcast; the second sees in-flight/recorded state instead.
    const ownerToken = randomUUID();
    const lease = await this.idempotency.acquireSendLease(
      pid,
      slotNonce,
      BROADCAST_CHAIN_SOLANA,
      "withdraw",
      ownerToken,
    );
    if (!lease.acquired) {
      if (lease.signature) {
        if (agent) await this.markAgentWithdrawBroadcast(pid, agent, lease.signature);
        return this.boundWithdrawResult(
          lease.signature,
          networkFee,
          protocolFee,
          feePolicyWarning ? { feePolicyWarning } : {},
        );
      }
      throw new ServiceUnavailableException(
        "Withdrawal is already in flight — check the wallet status before retrying",
      );
    }
    const stopHeartbeat = this.idempotency.startSendLeaseHeartbeat(
      pid,
      slotNonce,
      BROADCAST_CHAIN_SOLANA,
      "withdraw",
      ownerToken,
    );
    try {
      // N8-B: always decide from the CURRENT slot snapshot after acquiring
      // ownership, regardless of the earlier claimSlot result.
      const current = await this.idempotency.readSlot(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw");
      if (!current) {
        throw new ServiceUnavailableException("Withdrawal slot is missing — check the wallet status before retrying");
      }
      const plan = planSlotSend(current);
      if (plan.kind === "recorded") {
        if (agent) await this.markAgentWithdrawBroadcast(pid, agent, plan.signature);
        return {
          signature: plan.signature,
          networkFeeLamports: networkFee.toString(),
          protocolFeeLamports: protocolFee.toString(),
          status: this.resultStatusForSlot(plan.status),
          ...(feePolicyWarning ? { feePolicyWarning } : {}),
        };
      }
      if (plan.kind === "refuse") {
        if (plan.reason === "parked") {
          await this.parkUnreconciledSolana(pid, slotNonce, ownerToken);
          throw new ServiceUnavailableException(
            "Withdrawal may have been broadcast without a recoverable identity — parked for operator review; no funds moved twice",
          );
        }
        throw new ServiceUnavailableException(
          current.status === "parked-unreadable"
            ? "The network outcome is unclear and the request was parked for operator review — no funds moved twice"
            : "Withdrawal may still be confirming — check the wallet status before retrying",
        );
      }
      if (plan.kind === "recover-prepared") {
        return await this.recoverPreparedSolana(
          pid,
          adapter,
          chain.address,
          slotNonce,
          plan.preparedSignature,
          plan.preparedRaw,
          ownerToken,
          networkFee,
          protocolFee,
          agent,
          feePolicyWarning,
          leg,
        );
      }
      if (plan.kind === "recover-activation") {
        // N10: an activation leg belongs to the first-action path; never sign
        // a fresh active envelope over an in-flight/unresolved activation.
        throw new ServiceUnavailableException(
          "Withdrawal activation is still in flight — check the wallet status before retrying",
        );
      }

      const hooks = this.preparedHooks(pid, slotNonce, ownerToken);
      const resolveState = async (): Promise<ChainStateResolution> => {
        const slot = await this.idempotency
          .readSlot(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw")
          .catch(() => null);
        const candidate = slot?.preparedSignature ?? slot?.signature ?? null;
        return this.resolveSvmState(adapter, chain.address, chainNonce, candidate);
      };
      // ANT-800: ACTIVE path is V4-only (H1). V3 broadcast is closed: the
      // passkey-signed authorization carries `maxTotalFee` and the V4 program
      // enforces `total ≤ maxTotalFee` (FeeExceedsMax). Fee recipients stay
      // canonical (relayer signer + treasury PDA) — never caller-chosen (M1).
      let signature: string | null;
      if (dto.asset === "SOL") {
        const out = await this.idempotency.broadcastWithResolveThenAct({
          pid,
          nonce: slotNonce,
          chain: BROADCAST_CHAIN_SOLANA,
          entryPoint: "withdraw",
          ownerToken,
          broadcast: async () =>
            adapter
              .sponsoredWithdrawSolV4(
                pid,
                authorityCompressed,
                this.pubkeyOr400(PublicKey, dto.to, "Destination"),
                amount,
                version,
                networkFee,
                maxTotalFee,
                nonce,
                expiry,
                assertion,
                this.relayer(),
                undefined,
                await this.derivationAuthority(pid),
                hooks,
              )
              .then((sig) => ({ signature: sig, result: null })),
          resolveState,
        });
        signature = out.signature;
      } else {
        const mint = this.pubkeyOr400(PublicKey, dto.asset, "Asset mint");
        const out = await this.idempotency.broadcastWithResolveThenAct({
          pid,
          nonce: slotNonce,
          chain: BROADCAST_CHAIN_SOLANA,
          entryPoint: "withdraw",
          ownerToken,
          broadcast: async () =>
            adapter
              .sponsoredWithdrawTokenV4(
                pid,
                authorityCompressed,
                mint,
                this.pubkeyOr400(PublicKey, dto.to, "Destination"),
                amount,
                version,
                networkFee,
                maxTotalFee,
                nonce,
                expiry,
                assertion as never,
                this.relayer(),
                undefined,
                undefined,
                hooks,
              )
              .then((sig) => ({ signature: sig, result: null })),
          resolveState,
        });
        signature = out.signature;
      }
      if (!signature) {
        // Proven landed but unattributed (nonce consumed, no exact persisted
        // identity matched): never attach a guessed hash.
        await this.security.log(pid, RelayerH1Events.resolveLanded, {
          entryPoint: "withdraw",
          chain: BROADCAST_CHAIN_SOLANA,
          nonce: dto.nonce,
          unattributed: true,
        });
        throw new ServiceUnavailableException(
          "The withdrawal landed but its receipt is unreadable — support has been alerted, please check your balance before retrying",
        );
      }
      await this.markAgentWithdrawBroadcast(pid, agent, signature);

      const confirmation = await adapter.waitForConfirmation(signature, 8, 1000);
      if (confirmation === "failed") {
        // Post-confirmation failure: alert, never rebroadcast (H2.iii).
        await this.idempotency.recordOutcome(
          pid,
          slotNonce,
          BROADCAST_CHAIN_SOLANA,
          "withdraw",
          "failed",
          signature,
          ownerToken,
        );
        // Post-confirmation failure is not an intent rejection (closed H1.ii
        // cause set): legacy-namespace alert row, never rebroadcast.
        await this.security.log(pid, "withdraw.confirm_failed", {
          entryPoint: "withdraw",
          chain: BROADCAST_CHAIN_SOLANA,
          signature,
        });
      }
      const status = confirmation === "confirmed" ? "confirmed" : "pending";
      await this.security.log(pid, "withdraw.submitted", {
        signature,
        amount: amount.toString(),
        asset: dto.asset,
        networkFee: networkFee.toString(),
        protocolFee: protocolFee.toString(),
        feePolicyVersion: version,
        ...(feePolicyWarning ? { feePolicyWarning } : {}),
      });
      if (status === "confirmed") {
        await this.idempotency.recordOutcome(
          pid,
          slotNonce,
          BROADCAST_CHAIN_SOLANA,
          "withdraw",
          "confirmed",
          signature,
          ownerToken,
        );
        await this.security.log(pid, RelayerH1Events.resolveLanded, {
          chain: BROADCAST_CHAIN_SOLANA,
          entryPoint: "withdraw",
          nonce: dto.nonce,
          signature,
        });
      }
      await this.reconcile(pid, adapter, signature, networkFee, protocolFee, leg).catch((err) =>
        this.logger.warn(`withdraw reconcile failed for ${signature}: ${(err as Error).message}`),
      );
      return {
        signature,
        networkFeeLamports: networkFee.toString(),
        protocolFeeLamports: protocolFee.toString(),
        status,
        ...(feePolicyWarning ? { feePolicyWarning } : {}),
      };
    } finally {
      stopHeartbeat();
      await this.idempotency
        .releaseSendLease(pid, slotNonce, BROADCAST_CHAIN_SOLANA, "withdraw", ownerToken)
        .catch(() => undefined);
    }
  }

  /**
   * Post-confirmation reconciliation (spec E5): verify the program applied the
   * canonical v2 formula to the attested network fee, and that the attested fee
   * tracks the actual network charge. Divergence fires a security event + alert
   * log; relayer P&L (absorbed spikes) is logged per tx. The program guarantees
   * the rate and recipients; this guards the attested number.
   */
  private async reconcile(
    pid: string,
    adapter: SolanaAdapter,
    signature: string,
    networkFee: bigint,
    protocolFee: bigint,
    leg: { version: number; bps: number; chainMin: bigint },
    kind: SponsoredEntryPoint = "withdraw",
  ): Promise<void> {
    const expectedProtocol = solanaProtocolFeeOf(networkFee, leg.version);
    const parsed = await adapter.parseTransaction(signature).catch(() => null);
    const actual = parsed?.fee != null ? BigInt(parsed.fee) : null;
    const absorbed = absorbedLoss(networkFee, actual);
    const overAttested = actual != null && exceedsDriftBound(networkFee, actual);
    const formulaDiverged = protocolFee !== expectedProtocol;
    const actualStr = actual?.toString() ?? fmtBaseUnits(networkFee);
    await this.security.log(pid, `${kind}.reconciled`, {
      signature,
      networkFee: networkFee.toString(),
      protocolFee: protocolFee.toString(),
      protocolFeeExpected: expectedProtocol.toString(),
      actualNetworkFee: actual?.toString() ?? "unknown",
      relayerAbsorbed: fmtBaseUnits(absorbed),
      overAttested,
      formulaDiverged,
    });
    // H1.iv: per-tx relayer P&L, dashboarded per chain + entry point.
    await this.security.log(pid, RelayerH1Events.pnl, {
      chain: BROADCAST_CHAIN_SOLANA,
      entryPoint: kind,
      signature,
      absorbed: fmtBaseUnits(absorbed),
      attested: fmtBaseUnits(networkFee),
      actual: actualStr,
    });
    // H3: absorbed losses feed the per-chain spend-rate breaker.
    await this.breaker.recordAbsorbed(pid, BROADCAST_CHAIN_SOLANA, absorbed).catch((err) =>
      this.logger.warn(`breaker record failed: ${(err as Error).message}`),
    );
    if (formulaDiverged) {
      // H1.iii: protocol fee diverged from the canonical formula.
      await this.security.log(pid, RelayerH1Events.formulaMismatch, {
        chain: BROADCAST_CHAIN_SOLANA,
        entryPoint: kind,
        signature,
        attested: fmtBaseUnits(networkFee),
        actual: actualStr,
        expected: fmtBaseUnits(expectedProtocol),
        absorbed: fmtBaseUnits(absorbed),
      });
      this.logger.error(`${kind} formula anomaly: ${signature} protocol=${protocolFee} expected=${expectedProtocol}`);
      await this.security.log(pid, `${kind}.fee_divergence`, {
        signature,
        protocolFee: protocolFee.toString(),
        protocolFeeExpected: expectedProtocol.toString(),
        networkFee: networkFee.toString(),
        feePolicyVersion: leg.version,
      });
    }
    if (overAttested) {
      // H1.iii: attested fee exceeded the drift bound over the actual charge.
      await this.security.log(pid, RelayerH1Events.overAttested, {
        chain: BROADCAST_CHAIN_SOLANA,
        entryPoint: kind,
        signature,
        attested: fmtBaseUnits(networkFee),
        actual: actualStr,
        expected: actualStr,
        absorbed: fmtBaseUnits(absorbed),
      });
      this.logger.error(`${kind} over-attestation anomaly: ${signature} attested=${networkFee} actual=${actual}`);
      await this.security.log(pid, `${kind}.fee_divergence`, {
        signature,
        attestedNetworkFee: networkFee.toString(),
        actualNetworkFee: actual?.toString() ?? "unknown",
        feePolicyVersion: leg.version,
      });
    }
  }

  /** Decode + validate a generic execute call (caps, self-target, PDA delegation). */
  private async decodeExecuteCall(
    chainAddress: string,
    call: {
      target: string;
      metas: { address: string; writable: boolean; signer: boolean }[];
      data: string;
    },
    selection?: SolanaSelection,
  ): Promise<{ target: PublicKey; metas: { address: PublicKey; writable: boolean; signer: boolean }[]; data: Uint8Array }> {
    const { PublicKey, b64urlToBytes } = this.pidSolana;
    const programId = await this.chains.solanaProgramId(selection);
    const target = this.pubkeyOr400(PublicKey, call.target, "Target");
    if (target.toBase58() === new PublicKey(programId).toBase58()) {
      throw new BadRequestException("Target cannot be the smart-account program");
    }
    if (call.metas.length === 0 || call.metas.length > 64) {
      throw new BadRequestException("Execute metas must number 1..64");
    }
    const data = b64urlToBytes(call.data) as unknown as Uint8Array;
    if (data.length > 10_240) {
      throw new BadRequestException("Execute data exceeds 10_240 bytes");
    }
    const metas = call.metas.map((m) => ({ address: this.pubkeyOr400(PublicKey, m.address, "Execute meta"), writable: m.writable, signer: m.signer }));
    const delegates = metas.some((m) => m.signer && m.address.toBase58() === chainAddress);
    if (!delegates) {
      throw new BadRequestException("Execute must delegate the smart account as a signer");
    }
    return { target, metas, data };
  }

  /** Quote a generic execute: realtime network-cost estimate for the exact call shape. */
  async quoteExecute(
    pid: string,
    call: {
      target: string;
      metas: { address: string; writable: boolean; signer: boolean }[];
      data: string;
    },
    selection?: SolanaSelection,
  ): Promise<WithdrawQuote> {
    const adapter = await this.adapter(selection);
    const { chain } = await this.resolveSmart(pid);
    const leg = await this.solanaFeeLeg(selection);
    const chainTime = await adapter.chainTime();
    const solChain = await this.chains.solanaChain(selection).catch(() => undefined);
    const chainEcho = solChain ? { chain: { namespace: "solana" as const, reference: solChain.reference } } : {};
    const decoded = await this.decodeExecuteCall(chain.address, call, selection);
    if (await this.isActivated(adapter, chain.address)) {
      const networkFee = await adapter.estimateExecuteFee(decoded.target, decoded.metas, decoded.data.length);
      return {
        ...this.quoteEnvelope(networkFee, leg, chainTime, adapter.treasuryAddress().toBase58()),
        activation: this.noActivation(),
        ...chainEcho,
      };
    }
    // ANT-729 (WS3) first action: rent(80B) + composite message fee.
    const [compositeFee, rent] = await Promise.all([
      adapter.estimateCompositeExecuteFee(decoded.target, decoded.metas, decoded.data.length),
      adapter.rentExemption(),
    ]);
    const networkFee = compositeFee + rent;
    return {
      ...this.quoteEnvelope(networkFee, leg, chainTime, adapter.treasuryAddress().toBase58()),
      activation: {
        required: true,
        includedInTotal: true,
        estimate: networkFee.toString(),
        estimateBasis: `rent(80B,${rent})+getFeeForMessage(composite-activate_v4+execute_v4,${compositeFee})`,
        mode: "svm-composite",
      },
      ...chainEcho,
    };
  }

  /**
   * ANT-729 (WS3): lazy first-action execute — `[activate_v4 + execute_v4]`
   * atomically, else the automatic 2-step fallback. Mirrors
   * `withdrawFirstAction` (pre-claim FeeExceedsMax, H2 slot, reconcile).
   */
  private async executeFirstAction(
    pid: string,
    adapter: SolanaAdapter,
    accountAddress: string,
    decoded: { target: PublicKey; metas: { address: PublicKey; writable: boolean; signer: boolean }[]; data: Uint8Array },
    dto: {
      nonce: string;
      expiry: number;
      feePolicyVersion: number;
      quotedNetworkFeeLamports: string;
      maxTotalFeeLamports: string;
      assertion: { id: string; signature: string; authenticatorData: string; clientDataJSON: string };
      activation?: FirstActionAuth;
    },
    selection?: SolanaSelection,
  ): Promise<SponsoredWithdrawResult> {
    void selection;
    if (!dto.activation) {
      throw new ConflictException(
        "Account is not active yet — re-quote for first action and sign the activation segment",
      );
    }
    const first = dto.activation;

    await this.breaker.requireClosed(BROADCAST_CHAIN_SOLANA, "execute");

    const authority = await this.prisma.authority.findFirst({
      where: { pid, credentialId: dto.assertion.id, status: "active" },
    });
    if (!authority) {
      return this.reject(pid, "execute", dto.nonce, "unauthorized", new BadRequestException("Unknown or inactive passkey"));
    }
    if (first.assertion.id !== dto.assertion.id) {
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "unauthorized",
        new BadRequestException("Activation and spend must be signed by the same passkey"),
      );
    }

    // Submit settles under the SIGNED version (NFR-6: active + one-back with a
    // warning via gateSubmitVersion); activation and spend must settle the
    // same version (one intent, one fee leg).
    const feePolicyWarning = await this.gateSubmitVersion(pid, "execute", dto.nonce, dto.feePolicyVersion);
    const version = dto.feePolicyVersion;
    if (first.feePolicyVersion !== version) {
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "policy-unknown",
        new BadRequestException("Activation and spend must be quoted under the same fee policy version"),
      );
    }
    const leg = await this.solanaFeeLeg(selection, version);

    const chainNonce = await adapter.getNonce(pid, await this.derivationAuthority(pid)).catch(() => 0n);
    if (BigInt(dto.nonce) !== chainNonce) {
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "stale-nonce",
        new ConflictException("Authorization is stale — please try again (a newer nonce is active)"),
      );
    }
    const chainTime = await adapter.chainTime();
    for (const exp of [dto.expiry, first.expiry]) {
      if (exp <= chainTime) {
        return this.reject(pid, "execute", dto.nonce, "expired", new BadRequestException("Authorization expired — please try again"));
      }
      if (exp - chainTime > MAX_TTL_SECS) {
        return this.reject(
          pid,
          "execute",
          dto.nonce,
          "expired",
          new BadRequestException("Authorization lifetime exceeds 600 seconds — re-quote and try again"),
        );
      }
    }

    const [compositeFee, rent] = await Promise.all([
      adapter.estimateCompositeExecuteFee(decoded.target, decoded.metas, decoded.data.length),
      adapter.rentExemption(),
    ]);
    const networkFee = compositeFee + rent;
    const quoted = BigInt(dto.quotedNetworkFeeLamports);
    if (exceedsDriftBound(networkFee, quoted)) {
      await this.driftRejected(pid, "execute", quoted, networkFee);
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "drift",
        new ConflictException("Network fee moved — re-quote and try again"),
      );
    }
    const protocolFee = solanaProtocolFeeOf(networkFee, leg.version);
    const totalFee = networkFee + protocolFee;
    const maxTotalFee = this.amountOr400(dto.maxTotalFeeLamports, "Max total fee");
    if (exceedsMaxTotalFee(totalFee, maxTotalFee)) {
      await this.security.log(pid, "execute.max_total_exceeded", {
        firstAction: true,
        totalFee: totalFee.toString(),
        maxTotalFee: maxTotalFee.toString(),
        networkFee: networkFee.toString(),
        protocolFee: protocolFee.toString(),
        feePolicyVersion: version,
      });
      throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
    }

    // Fee must be covered by the prefunded PDA (no separate funding step).
    const smartSol = BigInt(await adapter.getBalanceOf(accountAddress));
    if (smartSol < totalFee) {
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "insufficient-funds",
        new BadRequestException(`Insufficient SOL for fee — need ${totalFee} lamports, have ${smartSol}`),
      );
    }
    const relayerBal = await adapter.getBalanceOf(this.relayer().publicKey.toBase58());
    if (BigInt(relayerBal) < compositeFee) {
      await this.security.log(pid, "execute.relayer_unfunded", { firstAction: true });
      throw new ServiceUnavailableException(
        "Peridot's fee service is briefly unavailable. No SOL was deducted from your wallet — please try again in a moment.",
      );
    }

    const authorityCompressed = coseToCompressedSecp256r1(Buffer.from(authority.publicKey)) as unknown as Uint8Array<ArrayBufferLike>;
    const spendAssertion = this.toPasskeyAssertion(dto.assertion);
    const activateAssertion = this.toPasskeyAssertion(first.assertion);
    const activateLeg = {
      feePolicyVersion: version,
      networkFeeLamports: networkFee,
      maxTotalFeeLamports: this.amountOr400(first.maxTotalFeeLamports, "Activation max total fee"),
      expiry: first.expiry,
      assertion: activateAssertion,
    };
    if (exceedsMaxTotalFee(totalFee, activateLeg.maxTotalFeeLamports)) {
      throw new ConflictException("Total fee exceeds your authorized activation maximum — re-quote and try again");
    }

    const slotHash = this.intentHash("execute", dto.assertion.signature, [
      decoded.target.toBase58(),
      decoded.data.length,
      dto.nonce,
      dto.expiry,
      version,
      "first-action",
      first.assertion.signature,
    ]);
    const claim = await this.idempotency.claimSlot(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, slotHash, "execute");
    if (claim.decision === "duplicate" && claim.signature) {
      return {
        signature: claim.signature,
        networkFeeLamports: networkFee.toString(),
        protocolFeeLamports: protocolFee.toString(),
        status: "confirmed",
        ...(feePolicyWarning ? { feePolicyWarning } : {}),
      };
    }
    if (claim.decision === "duplicate") {
      const resolved = await this.resolveDuplicateSlot(pid, adapter, accountAddress, "execute", dto.nonce, chainNonce, networkFee, protocolFee);
      if (resolved) return resolved;
    }

    let mode: Exclude<ActivationMode, "none"> = "svm-composite";
    let out: { signature: string | null };
    try {
      out = await this.idempotency.broadcastWithResolveThenAct({
        pid,
        nonce: dto.nonce,
        chain: BROADCAST_CHAIN_SOLANA,
        entryPoint: "execute",
        broadcast: () =>
          adapter
            .sponsoredActivatePlusExecuteV4(
              pid,
              authorityCompressed,
              activateLeg,
              {
                target: decoded.target,
                metas: decoded.metas,
                data: decoded.data,
                feePolicyVersion: version,
                networkFeeLamports: networkFee,
                maxTotalFeeLamports: maxTotalFee,
                nonce: chainNonce,
                expiry: dto.expiry,
                assertion: spendAssertion,
              },
              this.relayer(),
              undefined,
            )
            .then((sig) => ({ signature: sig, result: null })),
        resolveState: () => this.resolveSvmState(adapter, accountAddress, chainNonce, null),
      });
    } catch (err) {
      if (!(err instanceof Error) || !/TxTooLarge/.test(err.message)) throw err;
      mode = "svm-fallback-2step";
      await this.security.log(pid, "execute.first_action_fallback", { reason: "tx-too-large", mode });
      const relayer = this.relayer();
      await adapter.activateV4(pid, authorityCompressed, version, networkFee, activateLeg.maxTotalFeeLamports, first.expiry, relayer, undefined, activateAssertion);
      // Retry-safe: ACTIVE + same nonce retries through the normal execute path.
      out = await this.idempotency.broadcastWithResolveThenAct({
        pid,
        nonce: dto.nonce,
        chain: BROADCAST_CHAIN_SOLANA,
        entryPoint: "execute",
        broadcast: async () =>
          adapter
            .sponsoredExecuteV4(
              pid, authorityCompressed,
              decoded.target, decoded.metas, decoded.data,
              version, networkFee, maxTotalFee, chainNonce, dto.expiry, spendAssertion, relayer, undefined,
              await this.derivationAuthority(pid),
            )
            .then((sig) => ({ signature: sig, result: null })),
        resolveState: () => this.resolveSvmState(adapter, accountAddress, chainNonce, null),
      });
    }
    const signature = out.signature;
    if (!signature) {
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        entryPoint: "execute",
        chain: BROADCAST_CHAIN_SOLANA,
        nonce: dto.nonce,
        unattributed: true,
      });
      throw new ServiceUnavailableException(
        "The transaction landed but its receipt is unreadable — support has been alerted, please check your balance before retrying",
      );
    }

    const confirmation = await adapter.waitForConfirmation(signature, 8, 1000);
    if (confirmation === "failed") {
      await this.idempotency.recordOutcome(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, "execute", "failed", signature);
      await this.security.log(pid, "execute.confirm_failed", { entryPoint: "execute", chain: BROADCAST_CHAIN_SOLANA, signature, firstAction: true, mode });
    }
    const status = confirmation === "confirmed" ? "confirmed" : "pending";
    await this.security.log(pid, "execute.submitted", {
      signature,
      networkFee: networkFee.toString(),
      protocolFee: protocolFee.toString(),
      feePolicyVersion: version,
      firstAction: true,
      mode,
    });
    if (status === "confirmed") {
      await this.idempotency.recordOutcome(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, "execute", "confirmed", signature);
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        chain: BROADCAST_CHAIN_SOLANA,
        entryPoint: "execute",
        nonce: dto.nonce,
        signature,
      });
    }
    await this.reconcile(pid, adapter, signature, networkFee, protocolFee, leg, "execute").catch((err) =>
      this.logger.warn(`execute reconcile failed for ${signature}: ${(err as Error).message}`),
    );
    return {
      signature,
      networkFeeLamports: networkFee.toString(),
      protocolFeeLamports: protocolFee.toString(),
      status,
      activation: { mode },
      ...(feePolicyWarning ? { feePolicyWarning } : {}),
    };
  }

  async execute(
    pid: string,
    dto: {
      target: string;
      metas: { address: string; writable: boolean; signer: boolean }[];
      data: string;
      nonce: string;
      expiry: number;
      feePolicyVersion: number;
      /** The quoted networkFee the client signed against (drift reference, not a cap). */
      quotedNetworkFeeLamports: string;
      /**
       * User-approved upper bound on `networkFee + platformFee` carried by the
       * passkey-signed V4 authorization (spec B5). Enforced pre-broadcast,
       * fail-closed (re-quote); exact equality passes.
       */
      maxTotalFeeLamports: string;
      assertion: { id: string; signature: string; authenticatorData: string; clientDataJSON: string };
      /** ANT-729 (WS3): first-action authorization (required when not ACTIVE). */
      activation?: FirstActionAuth;
    },
    selection?: SolanaSelection,
  ): Promise<SponsoredWithdrawResult> {
    const adapter = await this.adapter(selection);
    const { chain } = await this.resolveSmart(pid);
    const preDecoded = await this.decodeExecuteCall(chain.address, dto, selection);
    if (!(await this.isActivated(adapter, chain.address))) {
      return this.executeFirstAction(pid, adapter, chain.address, preDecoded, dto, selection);
    }
    const decoded = preDecoded;

    // H3: fail-closed while the per-chain spend-rate breaker is open.
    await this.breaker.requireClosed(BROADCAST_CHAIN_SOLANA, "execute");

    // The asserting credential must be one of this wallet's active passkeys.
    const authority = await this.prisma.authority.findFirst({
      where: { pid, credentialId: dto.assertion.id, status: "active" },
    });
    if (!authority) {
      return this.reject(pid, "execute", dto.nonce, "unauthorized", new BadRequestException("Unknown or inactive passkey"));
    }

    // Submit settles under the SIGNED version (v1 traffic keeps v1 math).
    const feePolicyWarning = await this.gateSubmitVersion(pid, "execute", dto.nonce, dto.feePolicyVersion);
    const version = dto.feePolicyVersion;
    const leg = await this.solanaFeeLeg(selection, version);

    // Stale-nonce / expired / over-TTL rejections happen before broadcast.
    const chainNonce = BigInt(await adapter.getNonce(pid, await this.derivationAuthority(pid)));
    if (BigInt(dto.nonce) !== chainNonce) {
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "stale-nonce",
        new ConflictException("Authorization is stale — please try again (a newer nonce is active)"),
      );
    }
    const chainTime = await adapter.chainTime();
    if (dto.expiry <= chainTime) {
      return this.reject(pid, "execute", dto.nonce, "expired", new BadRequestException("Authorization expired — please try again"));
    }
    if (dto.expiry - chainTime > MAX_TTL_SECS) {
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "expired",
        new BadRequestException("Authorization lifetime exceeds 600 seconds — re-quote and try again"),
      );
    }

    // Attest the realtime network fee at submit time; fail closed when it drifted
    // beyond 120% of what the client quoted against.
    const quoted = BigInt(dto.quotedNetworkFeeLamports);
    const networkFee = await adapter.estimateExecuteFee(decoded.target, decoded.metas, decoded.data.length);
    if (exceedsDriftBound(networkFee, quoted)) {
      await this.driftRejected(pid, "execute", quoted, networkFee);
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "drift",
        new ConflictException("Network fee moved — re-quote and try again"),
      );
    }
    const protocolFee = solanaProtocolFeeOf(networkFee, leg.version);
    const totalFee = networkFee + protocolFee;

    // V4 user bound (spec B5/B-AC5): fail-closed pre-broadcast, like withdraw.
    const maxTotalFee = this.amountOr400(dto.maxTotalFeeLamports, "Max total fee");
    if (exceedsMaxTotalFee(totalFee, maxTotalFee)) {
      await this.security.log(pid, "execute.max_total_exceeded", {
        totalFee: totalFee.toString(),
        maxTotalFee: maxTotalFee.toString(),
        networkFee: networkFee.toString(),
        protocolFee: protocolFee.toString(),
        feePolicyVersion: version,
      });
      throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
    }

    // The generic call executes with full PDA authority: inner programs CAN debit
    // PDA-owned lamports/ATAs via the PDA-signer CPI; only the fee split is
    // balance-checked pre-broadcast. Safety rests on the passkey-signed call_hash
    // (program-verified, see contracts/svm/smart-account/src/instructions/execute.rs:162-172)
    // + user intent.
    const smartSol = BigInt(await adapter.getBalanceOf(chain.address));
    if (smartSol < totalFee) {
      return this.reject(
        pid,
        "execute",
        dto.nonce,
        "insufficient-funds",
        new BadRequestException(`Insufficient SOL for fee — need ${totalFee} lamports, have ${smartSol}`),
      );
    }

    // Relayer float pre-check (same fail-fast as activation).
    const relayerBal = await adapter.getBalanceOf(this.relayer().publicKey.toBase58());
    const feeForTx = await adapter.estimateExecuteFee(decoded.target, decoded.metas, decoded.data.length).catch(() => 5000n);
    if (BigInt(relayerBal) < feeForTx) {
      // Service outage, not an intent rejection (closed H1.ii cause set).
      await this.security.log(pid, "execute.relayer_unfunded", {});
      throw new ServiceUnavailableException(
        "Peridot's fee service is briefly unavailable. No SOL was deducted from your wallet — please try again in a moment.",
      );
    }

    const authorityCompressed = coseToCompressedSecp256r1(Buffer.from(authority.publicKey)) as unknown as Uint8Array<ArrayBufferLike>;
    const { b64urlToBytes } = this.pidSolana;
    const assertion: PasskeyAssertion = {
      credentialId: dto.assertion.id,
      signature: b64urlToBytes(dto.assertion.signature) as unknown as Uint8Array<ArrayBufferLike>,
      authenticatorData: b64urlToBytes(dto.assertion.authenticatorData) as unknown as Uint8Array<ArrayBufferLike>,
      clientDataJSON: b64urlToBytes(dto.assertion.clientDataJSON) as unknown as Uint8Array<ArrayBufferLike>,
    };

    // H2: claim the (pid, nonce, chain) slot (same semantics as withdraw).
    const slotHash = this.intentHash("execute", dto.assertion.signature, [
      dto.target,
      dto.data,
      dto.nonce,
      dto.expiry,
      version,
    ]);
    const claim = await this.idempotency.claimSlot(
      pid,
      dto.nonce,
      BROADCAST_CHAIN_SOLANA,
      slotHash,
      "execute",
    );
    if (claim.decision === "duplicate" && claim.signature) {
      return {
        signature: claim.signature,
        networkFeeLamports: networkFee.toString(),
        protocolFeeLamports: protocolFee.toString(),
        status: "confirmed",
      };
    }
    if (claim.decision === "duplicate") {
      const resolved = await this.resolveDuplicateSlot(
        pid,
        adapter,
        chain.address,
        "execute",
        dto.nonce,
        chainNonce,
        networkFee,
        protocolFee,
      );
      if (resolved) return resolved;
      // Proven non-landing → fall through to the single allowed broadcast.
    }

    const out = await this.idempotency.broadcastWithResolveThenAct({
      pid,
      nonce: dto.nonce,
      chain: BROADCAST_CHAIN_SOLANA,
      entryPoint: "execute",
      broadcast: async () =>
        adapter
          .sponsoredExecuteV4(
            pid,
            authorityCompressed,
            decoded.target,
            decoded.metas,
            decoded.data,
            version,
            networkFee,
            maxTotalFee,
            chainNonce,
            dto.expiry,
            assertion,
            this.relayer(),
            undefined,
            await this.derivationAuthority(pid),
          )
          .then((sig) => ({ signature: sig, result: null })),
      resolveState: () => this.resolveSvmState(adapter, chain.address, chainNonce, null),
    });
    const signature = out.signature;
    if (!signature) {
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        entryPoint: "execute",
        chain: BROADCAST_CHAIN_SOLANA,
        nonce: dto.nonce,
        unattributed: true,
      });
      throw new ServiceUnavailableException(
        "The transaction landed but its receipt is unreadable — support has been alerted, please check state before retrying",
      );
    }

    const confirmation = await adapter.waitForConfirmation(signature, 8, 1000);
    if (confirmation === "failed") {
      // Post-confirmation failure: alert, never rebroadcast (H2.iii).
      await this.idempotency.recordOutcome(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, "execute", "failed", signature);
      await this.security.log(pid, "execute.confirm_failed", {
        entryPoint: "execute",
        chain: BROADCAST_CHAIN_SOLANA,
        signature,
      });
    }
    const status = confirmation === "confirmed" ? "confirmed" : "pending";
    await this.security.log(pid, "execute.submitted", {
      signature,
      target: decoded.target.toBase58(),
      networkFee: networkFee.toString(),
      protocolFee: protocolFee.toString(),
      feePolicyVersion: version,
      dataLen: decoded.data.length,
      metaCount: decoded.metas.length,
      ...(feePolicyWarning ? { feePolicyWarning } : {}),
    });
    if (status === "confirmed") {
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        chain: "solana",
        entryPoint: "execute",
        nonce: dto.nonce,
        signature,
      });
    }
    await this.reconcile(pid, adapter, signature, networkFee, protocolFee, leg, "execute").catch((err) =>
      this.logger.warn(`execute reconcile failed for ${signature}: ${(err as Error).message}`),
    );
    if (status === "confirmed") {
      await this.idempotency.recordOutcome(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, "execute", "confirmed", signature);
    }
    return {
      signature,
      networkFeeLamports: networkFee.toString(),
      protocolFeeLamports: protocolFee.toString(),
      status,
      ...(feePolicyWarning ? { feePolicyWarning } : {}),
    };
  }

  private async decodeExecuteBatch(
    chainAddress: string,
    calls: { target: string; metas: { address: string; writable: boolean; signer: boolean }[]; data: string }[],
    selection?: SolanaSelection,
  ): Promise<{ target: PublicKey; metas: { address: PublicKey; writable: boolean; signer: boolean }[]; data: Uint8Array }[]> {
    if (calls.length === 0 || calls.length > 8) throw new BadRequestException("Batch must contain 1..8 calls");
    const { PublicKey, b64urlToBytes } = this.pidSolana;
    const programId = new PublicKey(await this.chains.solanaProgramId(selection)).toBase58();
    let totalMetas = 0;
    let totalData = 0;
    let delegates = false;
    const decoded = calls.map((call) => {
      const target = this.pubkeyOr400(PublicKey, call.target, "Target");
      if (target.toBase58() === programId) throw new BadRequestException("Target cannot be the smart-account program");
      if (call.metas.length === 0 || call.metas.length > 64) throw new BadRequestException("Execute metas must number 1..64");
      totalMetas += call.metas.length;
      if (totalMetas > 128) throw new BadRequestException("Batch metas exceed 128");
      const data = b64urlToBytes(call.data) as unknown as Uint8Array;
      totalData += data.length;
      if (totalData > 10_240) throw new BadRequestException("Batch data exceeds 10_240 bytes");
      const metas = call.metas.map((m) => ({ address: this.pubkeyOr400(PublicKey, m.address, "Execute meta"), writable: m.writable, signer: m.signer }));
      if (metas.some((m) => m.signer && m.address.toBase58() === chainAddress)) delegates = true;
      return { target, metas, data };
    });
    if (!delegates) throw new BadRequestException("Execute batch must delegate the smart account as a signer");
    return decoded;
  }

  async quoteExecuteBatch(
    pid: string,
    calls: { target: string; metas: { address: string; writable: boolean; signer: boolean }[]; data: string }[],
    selection?: SolanaSelection,
  ): Promise<WithdrawQuote> {
    const adapter = await this.adapter(selection);
    const { chain } = await this.resolveSmart(pid);
    if (!(await this.isActivated(adapter, chain.address))) {
      throw new BadRequestException("Account must be active before batch execution");
    }
    const decoded = await this.decodeExecuteBatch(chain.address, calls, selection);
    const leg = await this.solanaFeeLeg(selection);
    const chainTime = await adapter.chainTime();
    const solChain = await this.chains.solanaChain(selection).catch(() => undefined);
    const chainEcho = solChain ? { chain: { namespace: "solana" as const, reference: solChain.reference } } : {};
    const networkFee = await adapter.estimateExecuteBatchFee(decoded);
    return {
      ...this.quoteEnvelope(networkFee, leg, chainTime, adapter.treasuryAddress().toBase58()),
      activation: this.noActivation(),
      ...chainEcho,
    };
  }

  async executeBatch(
    pid: string,
    dto: {
      calls: { target: string; metas: { address: string; writable: boolean; signer: boolean }[]; data: string }[];
      nonce: string;
      expiry: number;
      feePolicyVersion: number;
      quotedNetworkFeeLamports: string;
      maxTotalFeeLamports: string;
      assertion: { id: string; signature: string; authenticatorData: string; clientDataJSON: string };
    },
    selection?: SolanaSelection,
    lookupTables?: string[],
  ): Promise<SponsoredWithdrawResult> {
    const adapter = await this.adapter(selection);
    const { chain } = await this.resolveSmart(pid);
    if (!(await this.isActivated(adapter, chain.address))) {
      throw new BadRequestException("Account must be active before batch execution");
    }
    const decoded = await this.decodeExecuteBatch(chain.address, dto.calls, selection);
    await this.breaker.requireClosed(BROADCAST_CHAIN_SOLANA, "execute");
    const authority = await this.prisma.authority.findFirst({
      where: { pid, credentialId: dto.assertion.id, status: "active" },
    });
    if (!authority) return this.reject(pid, "execute-batch", dto.nonce, "unauthorized", new BadRequestException("Unknown or inactive passkey"));
    const feePolicyWarning = await this.gateSubmitVersion(pid, "execute-batch", dto.nonce, dto.feePolicyVersion);
    const version = dto.feePolicyVersion;
    const leg = await this.solanaFeeLeg(selection, version);
    const chainNonce = BigInt(await adapter.getNonce(pid, await this.derivationAuthority(pid)));
    if (BigInt(dto.nonce) !== chainNonce) {
      return this.reject(pid, "execute-batch", dto.nonce, "stale-nonce", new ConflictException("Authorization is stale — please try again (a newer nonce is active)"));
    }
    const chainTime = await adapter.chainTime();
    if (dto.expiry <= chainTime) return this.reject(pid, "execute-batch", dto.nonce, "expired", new BadRequestException("Authorization expired — please try again"));
    if (dto.expiry - chainTime > MAX_TTL_SECS) return this.reject(pid, "execute-batch", dto.nonce, "expired", new BadRequestException("Authorization lifetime exceeds 600 seconds — re-quote and try again"));
    const quoted = BigInt(dto.quotedNetworkFeeLamports);
    const networkFee = await adapter.estimateExecuteBatchFee(decoded);
    if (exceedsDriftBound(networkFee, quoted)) {
      await this.driftRejected(pid, "execute-batch", quoted, networkFee);
      return this.reject(pid, "execute-batch", dto.nonce, "drift", new ConflictException("Network fee moved — re-quote and try again"));
    }
    const protocolFee = solanaProtocolFeeOf(networkFee, leg.version);
    const totalFee = networkFee + protocolFee;
    const maxTotalFee = this.amountOr400(dto.maxTotalFeeLamports, "Max total fee");
    if (exceedsMaxTotalFee(totalFee, maxTotalFee)) {
      await this.security.log(pid, "execute.max_total_exceeded", { totalFee: totalFee.toString(), maxTotalFee: maxTotalFee.toString(), networkFee: networkFee.toString(), protocolFee: protocolFee.toString(), feePolicyVersion: version });
      throw new ConflictException("Total fee exceeds your authorized maximum — re-quote and try again");
    }
    const smartSol = BigInt(await adapter.getBalanceOf(chain.address));
    if (smartSol < totalFee) {
      return this.reject(pid, "execute-batch", dto.nonce, "insufficient-funds", new BadRequestException(`Insufficient SOL for fee — need ${totalFee} lamports, have ${smartSol}`));
    }
    const relayerBal = await adapter.getBalanceOf(this.relayer().publicKey.toBase58());
    const feeForTx = await adapter.estimateExecuteBatchFee(decoded).catch(() => 5000n);
    if (BigInt(relayerBal) < feeForTx) {
      await this.security.log(pid, "execute.relayer_unfunded", {});
      throw new ServiceUnavailableException("Peridot's fee service is briefly unavailable. No SOL was deducted from your wallet — please try again in a moment.");
    }
    const authorityCompressed = coseToCompressedSecp256r1(Buffer.from(authority.publicKey)) as unknown as Uint8Array<ArrayBufferLike>;
    const { b64urlToBytes } = this.pidSolana;
    const assertion: PasskeyAssertion = {
      credentialId: dto.assertion.id,
      signature: b64urlToBytes(dto.assertion.signature) as unknown as Uint8Array<ArrayBufferLike>,
      authenticatorData: b64urlToBytes(dto.assertion.authenticatorData) as unknown as Uint8Array<ArrayBufferLike>,
      clientDataJSON: b64urlToBytes(dto.assertion.clientDataJSON) as unknown as Uint8Array<ArrayBufferLike>,
    };
    const slotHash = this.intentHash("execute-batch", dto.assertion.signature, [
      JSON.stringify(dto.calls),
      dto.nonce,
      dto.expiry,
      version,
    ]);
    const claim = await this.idempotency.claimSlot(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, slotHash, "execute-batch");
    if (claim.decision === "duplicate" && claim.signature) {
      return { signature: claim.signature, networkFeeLamports: networkFee.toString(), protocolFeeLamports: protocolFee.toString(), status: "confirmed" };
    }
    if (claim.decision === "duplicate") {
      const resolved = await this.resolveDuplicateSlot(pid, adapter, chain.address, "execute-batch", dto.nonce, chainNonce, networkFee, protocolFee);
      if (resolved) return resolved;
    }
    const out = await this.idempotency.broadcastWithResolveThenAct({
      pid,
      nonce: dto.nonce,
      chain: BROADCAST_CHAIN_SOLANA,
      entryPoint: "execute-batch",
      broadcast: async () =>
        adapter
          .sponsoredExecuteBatchV4(
            pid,
            authorityCompressed,
            decoded,
            version,
            networkFee,
            maxTotalFee,
            chainNonce,
            dto.expiry,
            assertion,
            this.relayer(),
            undefined,
            await this.derivationAuthority(pid),
            lookupTables,
          )
          .then((sig) => ({ signature: sig, result: null })),
      resolveState: () => this.resolveSvmState(adapter, chain.address, chainNonce, null),
    });
    const signature = out.signature;
    if (!signature) {
      await this.security.log(pid, RelayerH1Events.resolveLanded, { entryPoint: "execute-batch", chain: BROADCAST_CHAIN_SOLANA, nonce: dto.nonce, unattributed: true });
      throw new ServiceUnavailableException("The transaction landed but its receipt is unreadable — support has been alerted, please check state before retrying");
    }
    const confirmation = await adapter.waitForConfirmation(signature, 8, 1000);
    if (confirmation === "failed") {
      await this.idempotency.recordOutcome(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, "execute-batch", "failed", signature);
      await this.security.log(pid, "execute.confirm_failed", { entryPoint: "execute-batch", chain: BROADCAST_CHAIN_SOLANA, signature });
    }
    const status = confirmation === "confirmed" ? "confirmed" : "pending";
    await this.security.log(pid, "execute.submitted", {
      signature,
      networkFee: networkFee.toString(),
      protocolFee: protocolFee.toString(),
      feePolicyVersion: version,
      callCount: decoded.length,
      ...(feePolicyWarning ? { feePolicyWarning } : {}),
    });
    if (status === "confirmed") {
      await this.security.log(pid, RelayerH1Events.resolveLanded, { chain: "solana", entryPoint: "execute-batch", nonce: dto.nonce, signature });
    }
    await this.reconcile(pid, adapter, signature, networkFee, protocolFee, leg, "execute-batch").catch((err) =>
      this.logger.warn(`execute-batch reconcile failed for ${signature}: ${(err as Error).message}`),
    );
    if (status === "confirmed") {
      await this.idempotency.recordOutcome(pid, dto.nonce, BROADCAST_CHAIN_SOLANA, "execute-batch", "confirmed", signature);
    }
    return { signature, networkFeeLamports: networkFee.toString(), protocolFeeLamports: protocolFee.toString(), status, ...(feePolicyWarning ? { feePolicyWarning } : {}) };
  }
}
