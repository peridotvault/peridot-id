// Peridot wallet client (task 009) — the PRD_v5 §9 surface over the Solana adapter.

import { PublicKey } from "@peridotvault/pid-core";
import { buildExecuteV4Payload, fromHex, keccak256, toHex } from "@peridotvault/pid-core/dist/evm";
import { b64url, b64urlToBytes, buildActivatePayload, buildActivatePayloadV2, buildActivatePayloadV3, buildActivatePayloadV4, buildExecuteBatchPayloadV4, buildExecutePayloadV4, executeBatchCallHash, buildUpdateAuthorityPayloadV2, buildUpdateAuthorityPayloadV3, buildWithdrawPayload, buildWithdrawPayloadV2, buildWithdrawSolPayloadV4, buildWithdrawTokenPayload, buildWithdrawTokenPayloadV2, buildWithdrawTokenPayloadV4, executeCallHash, pidToSeed32, SolanaAdapter, SolanaRpc } from "@peridotvault/pid-solana";
import type { NftItem, ParsedTx, PasskeySigner, TokenBalance, TokenInfo, TransactionStatus } from "@peridotvault/pid-solana";
import { AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS } from "@peridotvault/pid-types";
import type { ApiError, Authority, Chain, ChainAccount, LinkedWallet, RegistryToken, WalletTransaction } from "@peridotvault/pid-types";
import { FeePayerManager, type SecretStore } from "@peridotvault/pid-core";
import { LocalHistoryStore, type HistoryStore, type HistorySyncState } from "@peridotvault/pid-core";
import { CACHE_TTL, cachedRead, invalidateCache, cacheGeneration } from "../internal/cache.js";
import {
  FeeApprovalDeniedError,
  normalizeFeeQuote,
  type FeeApprovalHandler,
  type FeeQuoteV2,
  type NormalizedFeeQuote,
} from "./fee-quote.js";

export interface PeridotWalletOptions {
  feePayerStore?: SecretStore;
  /**
   * Inline passkey signer — first-party PeridotID origin only. Omitted on
   * third-party origins: trust-critical methods then delegate to a popup on
   * `popupBaseUrl` (visible address bar) instead of signing in the dev DOM.
   */
  passkeySigner?: PasskeySigner;
  /** Popup host for delegated ceremonies (no prod default — caller-supplied). */
  popupBaseUrl?: string;
  historyStore?: HistoryStore;
}

export interface TopupInput {
  amount: string; // lamports (SOL) or raw token units, as a decimal string
  asset: string; // "SOL" or an SPL mint address
}

export interface WithdrawInput {
  amount: string;
  asset: string; // "SOL" or an SPL mint address
  to: string; // Solana address (or ATA for tokens)
  /**
   * Provider deposit address for agent-payment funding. When set, SPL funding
   * resolves it to a verified existing token account (fail-closed) and sends
   * both the resolved account and the deposit address to the API for binding.
   */
  depositAddress?: string;
  /** Agent-payment intent binding (intent id + reviewed version). */
  agentPaymentIntentId?: string;
  agentPaymentVersion?: number;
  /** Pre-signature dispatch claim id from POST /v1/agent/payments/:id/dispatch. */
  agentPaymentClaimId?: string;
  /** Effective payment deadline (ISO) — chain expiry is clamped below it. */
  agentPaymentExpiresAt?: string;
}

export interface EvmExecuteInput {
  chainReference: string;
  to: string;
  value: string;
  data: string;
  agentPaymentIntentId?: string;
  agentPaymentVersion?: number;
  /** Pre-signature dispatch claim id from POST /v1/agent/payments/:id/dispatch. */
  agentPaymentClaimId?: string;
  /** Effective payment deadline (ISO) — chain deadline is clamped below it. */
  agentPaymentExpiresAt?: string;
}

/** Chain authorization expiry: min(chainTime + 300s, payment deadline − safety margin). */
function boundChainExpiry(
  chainTime: number,
  agentBound: boolean,
  agentPaymentExpiresAt: string | undefined,
): number {
  const now = Math.floor(chainTime);
  const base = now + 300;
  if (!agentBound) return base;
  if (!agentPaymentExpiresAt) {
    throw new Error("Agent payment deadline is required — review the payment again before signing");
  }
  const deadlineSec = Math.floor(Date.parse(agentPaymentExpiresAt) / 1000);
  if (!Number.isFinite(deadlineSec)) {
    throw new Error("Agent payment deadline is invalid — review the payment again before signing");
  }
  const bound = deadlineSec - AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS;
  if (bound <= now) {
    throw new Error("Payment deadline is too close to sign safely — nothing was signed; review the payment again");
  }
  return Math.min(base, bound);
}

export interface EvmExecuteResult {
  txHash: string;
  status: "confirmed" | "pending";
  networkFeeWei: string;
  protocolFeeWei: string;
}

export interface EvmExecuteQuoteView {
  networkFee?: string;
  platformFee?: string;
  serviceFee?: string;
  feePolicyVersion?: number;
  totalFee?: string;
  maxTotalFee?: string;
  chainTime?: number;
  quoteId?: string;
  quotedAt?: string;
  expiresAt?: string;
  suggestedMaxTotalFee?: string;
  chainMinBaseUnits?: string;
  networkFeeAsset?: string;
  protocolFeeBps?: number;
  serviceFeeWei?: string;
  networkFeeWei?: string;
  totalFeeWei?: string;
  maxTotalFeeWei?: string;
  nonce: string;
  smartAccountAddress: string;
  chainId: string;
  chain?: { namespace: "eip155"; reference: string };
  /** Relayer fee recipient to bind into the signed V4 execute payload. */
  feeRecipient?: string;
}

export interface ExecuteMetaInput {
  address: string;
  writable: boolean;
  signer: boolean;
}

export interface ExecuteInput {
  target: string; // target program (never the smart-account program)
  metas: ExecuteMetaInput[]; // bound CPI accounts, in order (PDA as signer required)
  data: string; // base64url inner instruction data (≤ 10_240 bytes)
}

export interface ExecuteBatchCallInput {
  target: string;
  metas: ExecuteMetaInput[];
  data: string;
}

export interface ExecuteBatchInput {
  calls: ExecuteBatchCallInput[];
  /** Server-issued swap quote to bind this batch against. */
  quoteId?: string;
}

interface ApiLike {
  get<T>(path: string): Promise<{ ok: boolean; data: T | ApiError }>;
  post<T>(path: string, body?: unknown): Promise<{ ok: boolean; data: T | ApiError }>;
  /** Popup delegation (present on PeridotClient; absent on bare mocks). */
  popupRequest?<T>(action: string, payload?: unknown, opts?: { expectedPid?: string }): Promise<T>;
  /** Network the client talks to (present on PeridotClient; absent on mocks). */
  networkMode?(): "mainnet" | "testnet";
}

/**
 * Registry Solana row for one network. A deployed API serves a single network,
 * but local dev serves both from one registry — matching `isTestnet` is what
 * keeps a mainnet client off devnet balances. Fallback: the first row, for
 * registries that predate the `isTestnet` echo.
 */
export function pickSolanaChain(chains: Chain[], testnet: boolean): Chain | undefined {
  const rows = (chains ?? []).filter((c) => c.namespace === "solana");
  return rows.find((c) => c.isTestnet === testnet) ?? rows[0];
}

export type ActivationStatus =
  | "inactivated"
  | "funded"
  | "ready"
  | "activating"
  | "active"
  | "insufficient";

/**
 * Optional chain echo on Solana-scoped 2xx (ANT-39/ANT-41, additive).
 * Mirrors the backend `chain?: { namespace: "solana"; reference: string }`.
 * `reference` is the active registry Solana chain's reference verbatim
 * (today's seed: mainnet genesis hash reused as the row key; the *label*
 * comes from `isTestnet`, not the reference). Two public strings only —
 * no secrets/PII.
 */
export interface ChainEcho {
  namespace: "solana";
  reference: string;
}

/**
 * Thrown when a Solana-scoped 2xx carries a `chain` echo that does not match
 * the wallet's selected cluster. The response is discarded and the caller
 * MUST NOT sign/broadcast. Message names expected vs received references
 * (both public registry strings) and nothing secret.
 */
export class ClusterMismatchError extends Error {
  readonly expectedReference: string;
  readonly receivedReference: string;
  readonly receivedNamespace: string;

  constructor(expectedReference: string, received: { namespace: string; reference: string }) {
    super(
      `cluster-mismatch: wallet cluster "${expectedReference}" does not match response chain "${received.reference}" (namespace "${received.namespace}") — response discarded, nothing was signed`,
    );
    this.name = "ClusterMismatchError";
    this.expectedReference = expectedReference;
    this.receivedReference = received.reference;
    this.receivedNamespace = received.namespace;
  }
}

/**
 * Assert-on-2xx (ANT-41 §2 / AC9): compare an optional `chain` echo against
 * the wallet's selected cluster reference.
 * - Missing/null echo → legacy path, proceed (return silently).
 * - Missing selected reference → legacy path, proceed (no cluster to assert
 *   against; adapter resolution fails later with a clear error if needed).
 * - Match (`namespace === "solana"` + equal reference) → proceed.
 * - Anything else → throw ClusterMismatchError (discard, do not sign).
 */
export function assertChainEcho(
  echo: { namespace: string; reference: string } | null | undefined,
  selectedReference: string | null | undefined,
): void {
  if (!echo) return;
  if (!selectedReference) return;
  if (echo.namespace !== "solana" || echo.reference !== selectedReference) {
    throw new ClusterMismatchError(selectedReference, echo);
  }
}

/** Build the submit-time `chain` echo from a known selected reference. */
export function buildChainEcho(reference: string): ChainEcho {
  return { namespace: "solana", reference };
}

export interface ActivationView {
  status: ActivationStatus;
  smartAccountAddress: string;
  balanceLamports: number;
  requiredLamports: number;
  networkFeeLamports: number;
  protocolFeeBps: number;
  chainTime: number;
  treasury: string;
  feePolicyVersion: number;
  /** Optional chain echo (ANT-39/ANT-41): present when the registry has a Solana row. */
  chain?: ChainEcho;
  /**
   * Canonical fee-policy v2 fields (base-unit decimal strings) — present on
   * v2 backends (ANT-555), absent on v1 (legacy path: `networkFeeLamports`
   * above). Reads never break: old fields stay, new ones are additive.
   */
  networkFee?: string;
  platformFee?: string;
  totalFee?: string;
  maxTotalFee?: string;
  chainMinBaseUnits?: string;
  quoteId?: string;
  quotedAt?: string;
  /** Quote expiry (ISO-8601; expiresAt − quotedAt ≤ 300s). Past it → re-quote, never submit. */
  expiresAt?: string;
  /**
   * Present on submit results when the signed version trails the active
   * policy by one (ANT-730 NFR-6/AC-11). Non-blocking — render as a notice.
   */
  feePolicyWarning?: string;
}

/**
 * EVM activation view for one chain (ANT-730, spec ANT-727 §4/7).
 * The service leg is exposed twice — `serviceFeeWei` and the canonical
 * `platformFee` name the SAME value (with `serviceFee`/`protocolFee`
 * accepted as aliases) — so EVM quotes render through the same FeePanel
 * path as SVM quotes (AC-8). All amounts: base-unit decimal strings.
 */
export interface EvmActivationView {
  pid: string;
  chainReference: string;
  status: string;
  smartAccountAddress: string;
  deployed: boolean;
  balanceWei: string;
  requiredWei: string;
  networkFeeWei: string;
  protocolFeeBps: number;
  totalFeeWei: string;
  maxTotalFeeWei: string;
  serviceFeeWei: string;
  networkFee: string;
  platformFee: string;
  totalFee: string;
  maxTotalFee: string;
  feePolicyVersion: number;
  chainMinBaseUnits: string;
  /** Relayer fee recipient to bind into the signed V4 activation payload. */
  feeRecipient?: string;
  /**
   * Present on submit results when the signed version trails the active
   * policy by one (NFR-6). Non-blocking — render as a notice.
   */
  feePolicyWarning?: string;
}

/**
 * Active chain fee policy (ANT-730, spec ANT-727 §4.3/7.2, AC-18; ANT-743 pure 50%) —
 * GET /v1/fee-policy (public, no auth). The single display source of truth
 * wallets/SDKs must use instead of hardcoded numbers: version, percentage
 * leg, and the FX display source/date. Settlement is always base units
 * on-chain; rupiah figures are informational.
 *
 * `minFee` is the legacy per-chain floor map (base units keyed by CAIP-2 pair)
 * and is ABSENT on pure-percentage policies — always read it as optional
 * (`policy.minFee ?? {}`) and never present a floor as current pricing.
 */
export interface ChainFeePolicy {
  version: number;
  bps: number;
  minFee?: Record<string, string>;
  fxSource: string;
  fxAsOf: string | null;
  updatedAt: string;
  /** Admin list view only — exactly one version is active. */
  active?: boolean;
}

/** Sponsored-submit result: signature plus settled fees and an optional policy notice. */
export interface SponsoredSubmitResult {
  signature: string;
  networkFeeLamports: string;
  protocolFeeLamports: string;
  status: "confirmed" | "pending";
  /**
   * Present when the signed version trails the active policy by one
   * (ANT-730 NFR-6/AC-11). Non-blocking — render as a notice.
   */
  feePolicyWarning?: string;
}

export interface RotateInput {
  /** Credential id of the current (signing) authority. Defaults to the first active credential. */
  oldCredentialId?: string;
  /** Credential id of the already-registered replacement authority. */
  newCredentialId: string;
}

/** Solana-scoped fee quote with optional chain echo (withdraw + execute share the shape). */
export interface FeeQuoteView {
  networkFeeLamports: string;
  protocolFeeBps: number;
  feePolicyVersion: number;
  totalFeeLamports: string;
  chainTime: number;
  treasury: string;
  /** Optional chain echo (ANT-39/ANT-41): present when the registry has a Solana row. */
  chain?: ChainEcho;
  /**
   * Canonical fee-policy v2 fields (base-unit decimal strings) — present on
   * v2 backends (ANT-555), absent on v1 (legacy path). Field names normative
   * per ANT-544 §4.1. Reads never break: old fields stay, new ones additive.
   */
  /** Canonical alias of networkFeeLamports. */
  networkFee?: string;
  /**
   * v2 platform fee: the pure percentage leg — floor(networkFee×bps/10_000)
   * (ANT-743: no minima/floor; any chainMinBaseUnits the backend still echoes
   * is informational only and never raises the quoted service fee).
   */
  platformFee?: string;
  /** Legacy alias of platformFee. */
  protocolFeeLamports?: string;
  /** networkFee + platformFee at quote time (canonical alias of totalFeeLamports). */
  totalFee?: string;
  /**
   * Offered user-approved upper bound for the passkey-signed V4 authorization
   * (defaults to totalFee; the client MAY offer a higher bound for drift
   * headroom — submit enforces `totalFee ≤ maxTotalFee`, fail-closed).
   */
  maxTotalFee?: string;
  /** Legacy alias of maxTotalFee. */
  suggestedMaxTotalFee?: string;
  /** chainMin applied for this chain under the quoted policy version. */
  chainMinBaseUnits?: string;
  /** Informational quote id (submit re-attests — the id is not replay-checked). */
  quoteId?: string;
  quotedAt?: string;
  /** Quote expiry (ISO-8601; expiresAt − quotedAt ≤ 300s). Past it → re-quote, never submit. */
  expiresAt?: string;
}

/** Input for POST /v1/wallet/transactions/submit (ANT-39/ANT-41, additive). */
export interface SubmitTransactionInput {
  intentId: string;
  txHash: string;
  /** Legacy label field — kept for compat. Ignored server-side when `chain` is present. */
  network?: string;
  /** Optional chain echo (same shape as the 2xx echo). Server derives `network` from it. */
  chain?: ChainEcho;
}

function apiErrorMessage(data: unknown, fallback: string): string {
  if (typeof data === "object" && data !== null) {
    const raw = (data as { message?: unknown }).message;
    if (Array.isArray(raw)) return raw.join(" ");
    if (typeof raw === "string" && raw) return raw;
  }
  return fallback;
}

function isApiError(v: unknown): v is ApiError {
  return typeof v === "object" && v !== null && "statusCode" in v;
}

export class PeridotWallet {
  private adapterPromise: Promise<SolanaAdapter> | null = null;
  private readAdapterPromise: Promise<SolanaAdapter> | null = null;
  private readonly feePayer: FeePayerManager;
  private readonly passkeySigner: PasskeySigner | undefined;
  private readonly historyStore: HistoryStore;

  constructor(
    private readonly api: ApiLike,
    options: PeridotWalletOptions,
  ) {
    this.feePayer = new FeePayerManager(options.feePayerStore);
    // No silent inline default: an explicit signer means "this IS the trusted
    // origin" (first-party wallet / hosted popup page). Otherwise trust-critical
    // methods delegate to the popup (viaPopup throws without popupRequest).
    this.passkeySigner = options.passkeySigner;
    this.historyStore = options.historyStore ?? new LocalHistoryStore();
  }

 /**
   * Solana adapter, resolved once from the API chain registry (active `solana`
   * chain → first RPC URL + the `program` contract address). Chain/RPC config
   * lives in the DB registry, not in SDK options or env.
   */
  private async solana(): Promise<SolanaAdapter> {
    if (!this.adapterPromise) {
      this.adapterPromise = (async () => {
        const res = await this.api.get<Chain[]>("/v1/chains");
        if (!res.ok || isApiError(res.data) || !Array.isArray(res.data)) {
          throw new Error("Failed to load the chain registry");
        }
        const chain = pickSolanaChain(res.data as Chain[], this.api.networkMode?.() === "testnet");
        const rpcUrls = chain?.rpcUrls ?? [];
        const program = chain?.contracts?.find((k) => k.type === "program")?.address;
        if (!chain || rpcUrls.length === 0) throw new Error("Solana chain is not configured");
        if (!program) throw new Error("Solana program contract is not configured");
        return new SolanaAdapter(new SolanaRpc(rpcUrls), new PublicKey(program));
      })();
    }
    return this.adapterPromise;
  }

  /**
   * Read-only adapter for an arbitrary address (linked external wallet).
   * Balances need an RPC only — a chain with no PeridotID program yet still
   * reports what a normal wallet holds.
   */
  private async solanaReads(): Promise<SolanaAdapter> {
    if (!this.readAdapterPromise) {
      this.readAdapterPromise = (async () => {
        const res = await this.api.get<Chain[]>("/v1/chains");
        if (!res.ok || isApiError(res.data) || !Array.isArray(res.data)) {
          throw new Error("Failed to load the chain registry");
        }
        const chain = pickSolanaChain(res.data as Chain[], this.api.networkMode?.() === "testnet");
        const rpcUrls = chain?.rpcUrls ?? [];
        const program = chain?.contracts?.find((k) => k.type === "program")?.address;
        if (!chain || rpcUrls.length === 0) throw new Error("Solana chain is not configured");
        return program
          ? new SolanaAdapter(new SolanaRpc(rpcUrls), new PublicKey(program))
          : new SolanaAdapter(new SolanaRpc(rpcUrls));
      })();
    }
    return this.readAdapterPromise;
  }

  /**
   * Selected cluster reference from the API chain registry (the active
   * `solana` row's `reference`). Null when the registry has no Solana row
   * or is unreachable — callers treat that as the legacy path (proceed;
   * adapter resolution fails later with a clear error if signing is needed).
   * Best-effort, never throws.
   */
  private async selectedSolanaReference(): Promise<string | null> {
    try {
      const res = await this.api.get<Chain[]>("/v1/chains");
      if (!res.ok || isApiError(res.data) || !Array.isArray(res.data)) return null;
      return pickSolanaChain(res.data as Chain[], this.api.networkMode?.() === "testnet")?.reference ?? null;
    } catch {
      return null;
    }
  }

  /** Inline signer — throws a routable error when the caller runs popup-mode. */
  private signer(): PasskeySigner {    if (!this.passkeySigner) {
      throw new Error(
        "No passkey signer configured — signing inline is first-party-origin only. " +
          "Pass popupBaseUrl to delegate to the PeridotID popup, or pass an explicit passkeySigner.",
      );
    }
    return this.passkeySigner;
  }

  /** Delegate one trust-critical action to the PeridotID popup. */
  private viaPopup<T>(action: string, payload?: unknown, opts?: { expectedPid?: string }): Promise<T> {
    if (!this.api.popupRequest) {
      throw new Error(
        `Cannot ${action} without a passkey signer or popup — pass popupBaseUrl (popup flow) or passkeySigner (first-party origin).`,
      );
    }
    return this.api.popupRequest<T>(action, payload, opts);
  }

  private cachedPid: string | null = null;
  private pidGeneration = -1;

  /** The token identity's PID — also the seed for every address derivation. Cached. */
  private async pid(): Promise<string> {
    if (!this.cachedPid || this.pidGeneration !== cacheGeneration()) {
      this.cachedPid = null;
      const epoch = cacheGeneration();
      const res = await this.api.get<{ pid: string }>("/v1/identity/me");
      if (!res.ok || isApiError(res.data)) throw new Error("Not signed in");
      if (epoch !== cacheGeneration()) throw new Error("Wallet session changed");
      this.pidGeneration = epoch;
      this.cachedPid = (res.data as { pid: string }).pid;
    }
    return this.cachedPid;
  }

  private async chains(): Promise<ChainAccount[]> {
    const res = await this.api.get<ChainAccount[]>("/v1/account");
    if (!res.ok || isApiError(res.data)) throw new Error("Account not found — create an account first");
    return res.data as ChainAccount[];
  }

  /**
   * The smart-account address as stored by the API (the real deposit target). This is the
   * on-chain truth for balance reads — NOT a re-derivation, which can drift if the program
   * id changed after the account was created.
   */
  private async smartAccountAddress(): Promise<string | null> {
    const rows = await this.chains().catch(() => []);
    const smart = rows.find((c) => c.chainNamespace === "solana" && c.accountType === "smart_account");
    return smart?.address ?? null;
  }

  /**
   * The EVM counterfactual address for a chain (e.g. `"97"`, `"10143"`,
   * `"421614"`), as stored by the API. Same funding-before-deploy shape as Solana.
   */
  async evmSmartAccountAddress(chainReference: string): Promise<string | null> {
    const rows = await this.chains().catch(() => []);
    const evm = rows.find(
      (c) => c.chainNamespace === "eip155" && c.chainReference === chainReference && c.accountType === "smart_account",
    );
    return evm?.address ?? null;
  }

  private async authorityCompressed(): Promise<Uint8Array> {
    const res = await this.api.get<Authority[]>("/v1/credentials");
    const auth = Array.isArray(res.data) ? res.data[0] : undefined;
    if (!auth) throw new Error("No passkey registered");
    return b64urlToBytes(auth.publicKey);
  }

  /** The wallet's chain rows (idempotent setup lives in createAccount). */
  async me(): Promise<ChainAccount[] | ApiError> {
    return cachedRead("wallet.me", CACHE_TTL.session, async () => {
      const res = await this.api.get<ChainAccount[]>("/v1/account");
      return res.data;
    });
  }

  /** Ensure the wallet (idempotent) — returns its chain rows. */
  async createAccount(): Promise<ChainAccount[] | ApiError> {
    const res = await this.api.post<ChainAccount[]>("/v1/account");
    if (res.ok) invalidateCache("wallet.me");
    return res.data;
  }

  /**
   * Top up (deposit). Plain transfer only — account creation is a separate,
   * backend-gated + passkey-signed step (`activate()`), so topping up an
   * uninitialized address just funds it for later activation.
   */
  async topup(input: TopupInput, opts?: { expectedPid?: string }): Promise<{ signature: string }> {
    if (!this.passkeySigner) return this.viaPopup("topup", input, opts);
    const pid = await this.pid();
    const feePayer = await this.feePayer.getOrCreate();
    const lamports = BigInt(input.amount);

    const adapter = await this.solana();
    const signature =
      input.asset === "SOL"
        ? await adapter.depositSol(pid, await this.authorityCompressed(), feePayer, lamports)
        : await adapter.depositToken(pid, await this.authorityCompressed(), new PublicKey(input.asset), feePayer, lamports);
    return { signature };
  }

  /**
   * H3: claim-bound live dispatch check immediately before a passkey signer is
   * invoked. Runs the server's live policy (kill switch, grant/source, provider
   * simulation, deadline margin) without changing claim state; a refusal means
   * nothing is signed. After the signer has run and the relayer broadcasts, a
   * later policy change cannot recall the transaction.
   */
  private async assertAgentDispatchCheck(intentId: string, claimId: string): Promise<void> {
    const res = await this.api.post<{ ok?: boolean; message?: string; reason?: string }>(
      `/v1/agent/payments/${encodeURIComponent(intentId)}/dispatch/check`,
      { claimId },
    );
    if (!res.ok || (res.data as { ok?: unknown } | null)?.ok !== true) {
      const data = res.data as { message?: unknown; error?: { message?: unknown } } | null;
      const message =
        (typeof data?.message === "string" && data.message) ||
        (typeof data?.error?.message === "string" && data.error.message) ||
        "This payment can no longer be signed — nothing was signed or sent.";
      const error = new Error(message) as Error & { code?: string };
      error.code = "dispatch_check_refused";
      throw error;
    }
  }

  /**
   * Relayer-sponsored withdrawal (V4, ANT-800). Peridot's relayer pays the network fee (the smart
   * account is a PDA and can't); the smart account reimburses the attested network cost
   * in full plus the on-chain-recomputed protocol fee. The client signs the intent plus
   * the fee policy AND the user-approved `maxTotalFee` bound; the V4 program enforces
   * `total ≤ maxTotalFee` (FeeExceedsMax). V3 payloads are closed (H1) — this client
   * only signs V4. Fee recipients stay canonical (relayer signer + treasury PDA, M1).
   *
   * Fee-policy v2 (ANT-555): the submit carries the passkey-signed V4 bound
   * `maxTotalFeeLamports` (offered `maxTotalFee`, defaults to the quoted
   * totalFee — the client MAY raise it for drift headroom). Missing → 400;
   * `totalFee ≤ maxTotalFee` is enforced pre-broadcast (409 → re-quote).
   */
  async withdraw(input: WithdrawInput, opts?: { expectedPid?: string; onQuote?: FeeApprovalHandler }): Promise<SponsoredSubmitResult> {
    if (!this.passkeySigner) return this.viaPopup("withdraw", input, opts);
    if (input.agentPaymentIntentId) {
      if (!Number.isInteger(input.agentPaymentVersion) || (input.agentPaymentVersion as number) < 1) {
        throw new Error("Agent payment version is required — review the payment again before signing");
      }
      if (!input.agentPaymentClaimId) {
        throw new Error("Agent payment dispatch must be claimed before signing — nothing was signed");
      }
      if (!input.agentPaymentExpiresAt) {
        throw new Error("Agent payment deadline is required — review the payment again before signing");
      }
    }
    const pid = await this.pid();
    const amount = BigInt(input.amount);
    const accountId = pidToSeed32(pid);
    const adapter = await this.solana();
    let destination = new PublicKey(input.to);
    let requestTo = input.to;
    if (input.depositAddress) {
      if (input.asset === "SOL") {
        if (input.depositAddress !== input.to) {
          throw new Error("Destination does not match the provider deposit address — nothing was signed");
        }
      } else {
        // Explicit, fail-closed deposit target resolution (verified token
        // account for the mint, or its existing canonical ATA).
        const resolved = await adapter.resolveTokenDepositTarget(
          new PublicKey(input.asset),
          new PublicKey(input.depositAddress),
        );
        destination = resolved.tokenAccount;
        requestTo = resolved.tokenAccount.toBase58();
      }
    }

    const getQuote = async () => this.fetchWithdrawQuote(input.asset);

    const attempt = async (
      n: bigint,
      quote: NormalizedFeeQuote,
    ): Promise<SponsoredSubmitResult> => {
      const expiry = boundChainExpiry(
        quote.chainTime,
        Boolean(input.agentPaymentIntentId),
        input.agentPaymentExpiresAt,
      );
      const maxTotalFee = BigInt(quote.maxTotalFee);
      const p =
        input.asset === "SOL"
          ? await buildWithdrawSolPayloadV4({
              accountId32: accountId,
              nonce: n,
              amount,
              destination,
              expiry,
              feePolicyVersion: quote.feePolicyVersion,
              maxTotalFee,
            })
          : await buildWithdrawTokenPayloadV4({
              accountId32: accountId,
              nonce: n,
              amount,
              destinationAta: destination,
              expiry,
              feePolicyVersion: quote.feePolicyVersion,
              maxTotalFee,
              sourceAta: await adapter.tokenAta(pid, await this.authorityCompressed(), new PublicKey(input.asset)),
            });
      // H3: live claim-bound policy check immediately before the passkey signer.
      if (input.agentPaymentIntentId) {
        await this.assertAgentDispatchCheck(input.agentPaymentIntentId, input.agentPaymentClaimId as string);
      }
      const a = await this.signer().sign(p, {});
      const res = await this.api.post<SponsoredSubmitResult>("/v1/wallet/withdraw", {
        asset: input.asset,
        to: requestTo,
        ...(input.depositAddress ? { depositAddress: input.depositAddress } : {}),
        ...(input.agentPaymentIntentId
          ? {
              agentPaymentIntentId: input.agentPaymentIntentId,
              agentPaymentVersion: input.agentPaymentVersion,
              agentPaymentClaimId: input.agentPaymentClaimId,
            }
          : {}),
        amount: input.amount,
        nonce: n.toString(),
        expiry,
        feePolicyVersion: quote.feePolicyVersion,
        quotedNetworkFeeLamports: quote.networkFee,
        // v2 user-authorized bound (spec B5): enforced pre-broadcast by Tyler's
        // backend; stripped by the whitelist pipe on pre-v2 backends. V4
        // passkey-signed enforcement is Troy/Tyler's contract-side deliverable.
        maxTotalFeeLamports: quote.maxTotalFee,
        assertion: {
          id: a.credentialId,
          signature: b64url(a.signature),
          authenticatorData: b64url(a.authenticatorData),
          clientDataJSON: b64url(a.clientDataJSON),
        },
      });
      if (!res.ok || "statusCode" in res.data) {
        const msg = (res.data as { message?: string | string[] }).message ?? "Withdrawal failed";
        throw new Error(Array.isArray(msg) ? msg.join(" ") : msg);
      }
      return res.data as SponsoredSubmitResult;
    };

    const nonce = await adapter.getNonce(pid);
    const quote = await getQuote();
    // Pre-approval gate (ANT-557): the UI shows this exact quote and the
    // passkey ceremony runs only after the user approves it. Denial throws
    // FeeApprovalDeniedError — nothing signed, nothing charged.
    if (opts?.onQuote && !(await opts.onQuote(quote))) throw new FeeApprovalDeniedError();
    try {
      return await attempt(nonce, quote);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      // Stale nonce (another tx landed in between) — re-read and retry once.
      if (/stale|newer nonce/i.test(e.message)) {
        const freshNonce = await adapter.getNonce(pid);
        return attempt(freshNonce, quote);
      }
      // Network fee moved beyond the drift bound — re-quote once and sign fresh intent.
      if (/moved — re-quote|re-quote/i.test(e.message)) {
        const fresh = await getQuote();
        if (opts?.onQuote && !(await opts.onQuote(fresh))) throw new FeeApprovalDeniedError();
        const freshNonce = await adapter.getNonce(pid);
        return attempt(freshNonce, fresh);
      }
      throw e;
    }
  }

  /**
   * Fetch + normalize a withdraw fee quote WITHOUT signing (ANT-557).
   * Powers pre-approval panels; `withdraw` signs only after `onQuote` approves.
   */
  async quoteWithdraw(asset: string): Promise<NormalizedFeeQuote> {
    return this.fetchWithdrawQuote(asset);
  }

  private async fetchWithdrawQuote(asset: string): Promise<NormalizedFeeQuote> {
    const quoteRes = await this.api.post<FeeQuoteView & FeeQuoteV2>(
      "/v1/wallet/withdraw/quote",
      { asset },
    );
    if (!quoteRes.ok || "statusCode" in quoteRes.data) throw new Error("Failed to get a fee quote");
    const quote = quoteRes.data as FeeQuoteView & FeeQuoteV2;
    // Assert-on-2xx (ANT-41 AC9): mismatch discards the quote — never sign/broadcast.
    // Missing echo → legacy path (proceed). Throws ClusterMismatchError on mismatch.
    assertChainEcho(quote.chain, await this.selectedSolanaReference());
    return normalizeFeeQuote(quote);
  }

  /**
   * PeridotID EVM smart-account owner execute (V4, post-activation). Quotes the
   * relayer fee, shows it via `onQuote` (nothing signs before approval), then
   * passkey-signs the bound V4 `executeV4` payload and submits through the
   * relayer. The API re-validates the exact operation against the approved
   * agent-payment plan when `agentPaymentIntentId` is supplied.
   */
  async evmExecute(input: EvmExecuteInput, opts?: { onQuote?: FeeApprovalHandler }): Promise<EvmExecuteResult> {
    if (!this.passkeySigner) throw new Error("EVM smart-account funding requires an inline passkey signer");
    if (!/^[0-9]+$/.test(input.chainReference)) throw new Error("Invalid EVM chain reference");
    if (!/^0x[0-9a-fA-F]{40}$/.test(input.to)) throw new Error("Invalid EVM execute target");
    if (!/^\d+$/.test(input.value)) throw new Error("Invalid EVM execute value");
    if (!/^0x[0-9a-fA-F]*$/.test(input.data)) throw new Error("Invalid EVM execute calldata");
    if (input.agentPaymentIntentId) {
      if (!Number.isInteger(input.agentPaymentVersion) || (input.agentPaymentVersion as number) < 1) {
        throw new Error("Agent payment version is required — review the payment again before signing");
      }
      if (!input.agentPaymentClaimId) {
        throw new Error("Agent payment dispatch must be claimed before signing — nothing was signed");
      }
      if (!input.agentPaymentExpiresAt) {
        throw new Error("Agent payment deadline is required — review the payment again before signing");
      }
    }
    const base = `/v1/account/evm/${encodeURIComponent(input.chainReference)}/execute`;
    const binding = {
      ...(input.agentPaymentIntentId
        ? {
            agentPaymentIntentId: input.agentPaymentIntentId,
            agentPaymentVersion: input.agentPaymentVersion,
            agentPaymentClaimId: input.agentPaymentClaimId,
          }
        : {}),
    };
    const getQuote = async () => {
      const res = await this.api.post<EvmExecuteQuoteView>(`${base}/quote`, {
        to: input.to,
        value: input.value,
        data: input.data,
        ...binding,
      });
      if (!res.ok || isApiError(res.data)) throw new Error(apiErrorMessage(res.data, "Failed to get a fee quote"));
      const raw = res.data as EvmExecuteQuoteView;
      if (!raw.chain || raw.chain.namespace !== "eip155" || raw.chain.reference !== input.chainReference) {
        throw new Error("Fee quote chain does not match the selected EVM chain — nothing was signed");
      }
      if (!/^0x[0-9a-fA-F]{40}$/.test(raw.smartAccountAddress ?? "")) {
        throw new Error("Fee quote is missing the smart-account address");
      }
      if (!/^\d+$/.test(raw.nonce ?? "")) throw new Error("Fee quote is missing the account nonce");
      if (!/^0x[0-9a-fA-F]{40}$/.test(raw.feeRecipient ?? "")) {
        throw new Error("Fee quote is missing the relayer fee recipient — nothing was signed");
      }
      const { chain: _chain, ...feeRaw } = raw;
      const normalized = normalizeFeeQuote(feeRaw);
      return { raw, normalized };
    };

    const attempt = async (quote: { raw: EvmExecuteQuoteView; normalized: NormalizedFeeQuote }): Promise<EvmExecuteResult> => {
      const deadline = boundChainExpiry(
        quote.normalized.chainTime,
        Boolean(input.agentPaymentIntentId),
        input.agentPaymentExpiresAt,
      );
      const payload = buildExecuteV4Payload({
        chainId: BigInt(input.chainReference),
        account: quote.raw.smartAccountAddress,
        nonce: BigInt(quote.raw.nonce),
        target: input.to,
        value: BigInt(input.value),
        dataHash: keccak256(fromHex(input.data)),
        deadline,
        feePolicyVersion: quote.normalized.feePolicyVersion,
        maxTotalFee: BigInt(quote.normalized.maxTotalFee),
        feeRecipient: quote.raw.feeRecipient as string,
      });
      // H3: live claim-bound policy check immediately before the passkey signer.
      if (input.agentPaymentIntentId) {
        await this.assertAgentDispatchCheck(input.agentPaymentIntentId, input.agentPaymentClaimId as string);
      }
      const a = await this.signer().sign(payload, {});
      const r = a.signature.slice(0, 32);
      const s = a.signature.slice(32);
      const res = await this.api.post<EvmExecuteResult>(base, {
        to: input.to,
        value: input.value,
        data: input.data,
        deadline,
        feePolicyVersion: quote.normalized.feePolicyVersion,
        maxTotalFeeWei: quote.normalized.maxTotalFee,
        quotedNetworkFeeWei: quote.normalized.networkFee,
        assertion: {
          id: a.credentialId,
          r: "0x" + toHex(r),
          s: "0x" + toHex(s),
          authenticatorData: "0x" + toHex(a.authenticatorData),
          clientDataJSON: b64url(a.clientDataJSON),
        },
        ...binding,
      });
      if (!res.ok || isApiError(res.data)) throw new Error(apiErrorMessage(res.data, "EVM execute failed"));
      const out = res.data as EvmExecuteResult;
      if (!/^0x[0-9a-fA-F]{64}$/.test(out.txHash ?? "")) {
        throw new Error("The relayer returned an invalid transaction hash");
      }
      return out;
    };

    const quote = await getQuote();
    if (opts?.onQuote && !(await opts.onQuote(quote.normalized))) throw new FeeApprovalDeniedError();
    try {
      return await attempt(quote);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      if (/newer nonce|stale nonce|re-quote|drift|moved/i.test(e.message)) {
        const fresh = await getQuote();
        if (opts?.onQuote && !(await opts.onQuote(fresh.normalized))) throw new FeeApprovalDeniedError();
        return attempt(fresh);
      }
      throw e;
    }
  }

  /**
   * Relayer-sponsored generic execute (V4, disc 13, ANT-800) — wallet parity with the EVM
   * `executeV4`: one passkey-signed intent drives an arbitrary Solana call with
   * the PDA as signer. The client signs `call_hash` plus the fee policy AND
   * `maxTotalFee`; the server re-quotes once if fees moved beyond the drift bound.
   * V3 execute payloads are closed (H1).
   */
  async execute(input: ExecuteInput, opts?: { expectedPid?: string; onQuote?: FeeApprovalHandler }): Promise<SponsoredSubmitResult> {
    if (!this.passkeySigner) return this.viaPopup("execute", input, opts);
    const pid = await this.pid();
    const accountId = pidToSeed32(pid);
    const adapter = await this.solana();
    const target = new PublicKey(input.target);
    const metas = input.metas.map((m) => ({ address: new PublicKey(m.address), writable: m.writable, signer: m.signer }));
    const data = b64urlToBytes(input.data);

    const getQuote = async () => this.fetchExecuteQuote(input);

    const attempt = async (
      n: bigint,
      quote: NormalizedFeeQuote,
    ): Promise<SponsoredSubmitResult> => {
      const expiry = Math.floor(quote.chainTime) + 300;
      const callHash = await executeCallHash(target, metas, data);
      const p = await buildExecutePayloadV4(accountId, n, expiry, quote.feePolicyVersion, BigInt(quote.maxTotalFee), callHash);
      const a = await this.signer().sign(p, {});
      const res = await this.api.post<SponsoredSubmitResult>("/v1/wallet/execute", {
        target: input.target,
        metas: input.metas,
        data: input.data,
        nonce: n.toString(),
        expiry,
        feePolicyVersion: quote.feePolicyVersion,
        quotedNetworkFeeLamports: quote.networkFee,
        // v2 user-authorized bound (spec B5; see withdraw for the full note).
        maxTotalFeeLamports: quote.maxTotalFee,
        assertion: {
          id: a.credentialId,
          signature: b64url(a.signature),
          authenticatorData: b64url(a.authenticatorData),
          clientDataJSON: b64url(a.clientDataJSON),
        },
      });
      if (!res.ok || "statusCode" in res.data) {
        const msg = (res.data as { message?: string | string[] }).message ?? "Execute failed";
        throw new Error(Array.isArray(msg) ? msg.join(" ") : msg);
      }
      return res.data as SponsoredSubmitResult;
    };

    const nonce = await adapter.getNonce(pid);
    const quote = await getQuote();
    // Pre-approval gate (ANT-557): same contract as withdraw — nothing signs
    // before the UI approves this exact quote.
    if (opts?.onQuote && !(await opts.onQuote(quote))) throw new FeeApprovalDeniedError();
    try {
      return await attempt(nonce, quote);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      // Stale nonce (another tx landed in between) — re-read and retry once.
      if (/stale|newer nonce/i.test(e.message)) {
        const freshNonce = await adapter.getNonce(pid);
        return attempt(freshNonce, quote);
      }
      // Network fee moved beyond the drift bound — re-quote once and sign fresh intent.
      if (/moved — re-quote|re-quote/i.test(e.message)) {
        const fresh = await getQuote();
        if (opts?.onQuote && !(await opts.onQuote(fresh))) throw new FeeApprovalDeniedError();
        const freshNonce = await adapter.getNonce(pid);
        return attempt(freshNonce, fresh);
      }
      throw e;
    }
  }

  /**
   * Relayer-sponsored batch execute (V4 domain, disc 36): several CPI calls
   * under one passkey assertion.
   */
  async executeBatch(input: ExecuteBatchInput, opts?: { expectedPid?: string; onQuote?: FeeApprovalHandler }): Promise<SponsoredSubmitResult> {
    if (!this.passkeySigner) throw new Error("executeBatch requires an inline passkey signer");
    const pid = await this.pid();
    const accountId = pidToSeed32(pid);
    const adapter = await this.solana();
    const calls = input.calls.map((call) => ({
      target: new PublicKey(call.target),
      metas: call.metas.map((m) => ({ address: new PublicKey(m.address), writable: m.writable, signer: m.signer })),
      data: b64urlToBytes(call.data),
    }));

    const getQuote = async () => {
      const quoteRes = await this.api.post<FeeQuoteView & FeeQuoteV2>("/v1/wallet/execute-batch/quote", { calls: input.calls });
      if (!quoteRes.ok || "statusCode" in quoteRes.data) throw new Error("Failed to get a fee quote");
      const quote = quoteRes.data as FeeQuoteView & FeeQuoteV2;
      assertChainEcho(quote.chain, await this.selectedSolanaReference());
      return normalizeFeeQuote(quote);
    };

    const attempt = async (n: bigint, quote: NormalizedFeeQuote): Promise<SponsoredSubmitResult> => {
      const expiry = Math.floor(quote.chainTime) + 300;
      const callHash = await executeBatchCallHash(calls);
      const p = await buildExecuteBatchPayloadV4(accountId, n, expiry, quote.feePolicyVersion, BigInt(quote.maxTotalFee), callHash);
      const a = await this.signer().sign(p, {});
      const res = await this.api.post<SponsoredSubmitResult>("/v1/wallet/execute-batch", {
        calls: input.calls,
        ...(input.quoteId ? { quoteId: input.quoteId } : {}),
        nonce: n.toString(),
        expiry,
        feePolicyVersion: quote.feePolicyVersion,
        quotedNetworkFeeLamports: quote.networkFee,
        maxTotalFeeLamports: quote.maxTotalFee,
        assertion: {
          id: a.credentialId,
          signature: b64url(a.signature),
          authenticatorData: b64url(a.authenticatorData),
          clientDataJSON: b64url(a.clientDataJSON),
        },
      });
      if (!res.ok || "statusCode" in res.data) {
        const msg = (res.data as { message?: string | string[] }).message ?? "Execute failed";
        throw new Error(Array.isArray(msg) ? msg.join(" ") : msg);
      }
      return res.data as SponsoredSubmitResult;
    };

    const nonce = await adapter.getNonce(pid);
    const quote = await getQuote();
    if (opts?.onQuote && !(await opts.onQuote(quote))) throw new FeeApprovalDeniedError();
    try {
      return await attempt(nonce, quote);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      if (/stale|newer nonce/i.test(e.message)) {
        const freshNonce = await adapter.getNonce(pid);
        return attempt(freshNonce, quote);
      }
      if (/moved — re-quote|re-quote/i.test(e.message)) {
        const fresh = await getQuote();
        if (opts?.onQuote && !(await opts.onQuote(fresh))) throw new FeeApprovalDeniedError();
        const freshNonce = await adapter.getNonce(pid);
        return attempt(freshNonce, fresh);
      }
      throw e;
    }
  }

  /**
   * Fetch + normalize an execute fee quote WITHOUT signing (ANT-557).
   * Powers pre-approval panels; `execute` signs only after `onQuote` approves.
   */
  async quoteExecute(input: ExecuteInput): Promise<NormalizedFeeQuote> {
    return this.fetchExecuteQuote(input);
  }

  private async fetchExecuteQuote(input: ExecuteInput): Promise<NormalizedFeeQuote> {
    const quoteRes = await this.api.post<FeeQuoteView & FeeQuoteV2>(
      "/v1/wallet/execute/quote",
      { target: input.target, metas: input.metas, data: input.data },
    );
    if (!quoteRes.ok || "statusCode" in quoteRes.data) throw new Error("Failed to get a fee quote");
    const quote = quoteRes.data as FeeQuoteView & FeeQuoteV2;
    // Assert-on-2xx (ANT-41 AC9): mismatch discards the quote — never sign/broadcast.
    assertChainEcho(quote.chain, await this.selectedSolanaReference());
    return normalizeFeeQuote(quote);
  }

  async waitForConfirmation(signature: string, attempts = 8, intervalMs = 1000): Promise<"confirmed" | "failed" | "pending"> {
    return (await this.solana()).waitForConfirmation(signature, attempts, intervalMs);
  }

  async getTransactionStatus(signature: string): Promise<TransactionStatus> {
    return (await this.solana()).getStatus(signature);
  }

  async getBalance(): Promise<number> {
    const address = await this.smartAccountAddress();
    return address ? (await this.solana()).getBalanceOf(address) : 0;
  }

  /** SPL token balances held by the smart account (with their account/ATA addresses). */
  async tokens(): Promise<TokenBalance[]> {
    const address = await this.smartAccountAddress();
    return address ? (await this.solana()).getTokenBalancesOf(address) : [];
  }

  /**
   * Read-only assets of any Solana address — the linked external wallets the
   * Home source picker shows next to the smart account. Never signs.
   *
   * Reads go through the API so the server's registry RPC list (with server-
   * reachable failover) answers `getTokenAccountsByOwner`; browser-facing
   * public RPCs reject that method on mainnet.
   */
  async solanaAssetsOf(address: string): Promise<{ balance: number; tokens: TokenBalance[]; tokensIncomplete?: boolean }> {
    const reference = await this.selectedSolanaReference();
    const params = new URLSearchParams({ address });
    if (reference) params.set("chainReference", reference);
    const res = await this.api.get<{ balance: number; tokens: TokenBalance[]; tokensIncomplete?: boolean }>(
      `/v1/wallet/solana-assets?${params.toString()}`,
    );
    if (!res.ok || isApiError(res.data)) throw new Error("Solana assets unavailable");
    const data = res.data as { balance?: unknown; tokens?: unknown; tokensIncomplete?: unknown };
    if (typeof data.balance !== "number" || !Array.isArray(data.tokens)) {
      throw new Error("Invalid Solana assets response");
    }
    return {
      balance: data.balance,
      tokens: data.tokens as TokenBalance[],
      ...(data.tokensIncomplete === true ? { tokensIncomplete: true } : {}),
    };
  }

  /**
   * Curated registry rows for Solana (fail-open to [] — the list then shows
   * short mints). Metadata + visibility are admin-managed, never third-party.
   */
  async tokensRegistry(): Promise<RegistryToken[]> {
    try {
      const res = await this.api.get<RegistryToken[]>("/v1/tokens?namespace=solana");
      if (!res.ok || isApiError(res.data) || !Array.isArray(res.data)) return [];
      return res.data as RegistryToken[];
    } catch {
      return [];
    }
  }

  /**
   * Phantom-style list: on-chain SPL + Token-2022 balances joined with the
   * curated registry. Unknown mints render the same, minus metadata. Pinned
   * rows (e.g. USDC) render even at zero balance. Raw `tokens()` stays for
   * balance checks/history.
   */
  async tokensEnriched(): Promise<TokenInfo[]> {
    const pid = await this.pid();
    const adapter = await this.solana();
    const address = await this.smartAccountAddress();
    const [balances, registry] = await Promise.all([
      address ? adapter.getTokenBalancesOf(address) : Promise.resolve([] as TokenBalance[]),
      this.tokensRegistry(),
    ]);
    const byMint = new Map(registry.map((r) => [r.mint, r]));
    const out: TokenInfo[] = balances
      .filter((b) => b.amount !== "0")
      .map((b) => {
        const meta = byMint.get(b.mint);
        byMint.delete(b.mint);
        return meta
          ? { ...b, name: meta.name, symbol: meta.symbol, image: meta.logoUrl ?? undefined, pinned: meta.isPinned }
          : { ...b };
      });
    for (const meta of byMint.values()) {
      if (!meta.isPinned) continue;
      const ata = await adapter.tokenAta(pid, await this.authorityCompressed(), new PublicKey(meta.mint)).catch(() => null);
      out.push({
        mint: meta.mint,
        amount: "0",
        decimals: meta.decimals,
        account: ata ? ata.toBase58() : "",
        name: meta.name,
        symbol: meta.symbol,
        image: meta.logoUrl ?? undefined,
        pinned: true,
      });
    }
    return out;
  }

  /** Heuristic NFT inventory (SPL 0-decimal ×1; misses Token-2022/cNFTs — no DAS). */
  async nfts(): Promise<NftItem[]> {
    const address = await this.smartAccountAddress();
    return address ? (await this.solana()).getNftsOf(address) : [];
  }

  /**
   * Activate the smart account (V4). The claim is passkey-signed (payload binds op-tag,
   * account, authority, policy, maxTotalFee, expiry) so nobody else can
   * squat the PDA or change the fee policy; the server's relayer only submits.
   * Reads the live view first for policy + chain time. ANT-895/B2: V3
   * broadcasts are closed on-chain — the client only signs V4.
   */
  async activate(opts?: { expectedPid?: string }): Promise<ActivationView | ApiError> {
    if (!this.passkeySigner) return this.viaPopup("activate", undefined, opts);
    const pid = await this.pid();
    const viewRes = await this.activation();
    if (isApiError(viewRes)) return viewRes;
    // Assert-on-2xx (ANT-41 AC9): mismatch discards the view — MUST NOT sign/broadcast.
    // Missing echo → legacy path (proceed). Throws ClusterMismatchError on mismatch.
    assertChainEcho(viewRes.chain, await this.selectedSolanaReference());
    const authority = await this.authorityCompressed();
    const expiry = Math.floor(viewRes.chainTime) + 300;
    // V4 user bound (spec B5, backend ANT-555): required — missing → 400.
    // v2 views carry the offered `maxTotalFee` (defaults to totalFee);
    // legacy v1 views fall back to the network fee (v1 backends ignore it).
    const maxTotalFee = BigInt(viewRes.maxTotalFee ?? viewRes.totalFee ?? viewRes.networkFeeLamports.toString());
    const payload = await buildActivatePayloadV4(
      pidToSeed32(pid),
      authority,
      viewRes.feePolicyVersion,
      maxTotalFee,
      expiry,
    );
    const a = await this.signer().sign(payload, {});
    const res = await this.api.post<ActivationView>(`/v1/account/activate`, {
      expiry,
      feePolicyVersion: viewRes.feePolicyVersion,
      quotedNetworkFeeLamports: viewRes.networkFeeLamports.toString(),
      // V4 user bound (spec B5, backend ANT-555): required — missing → 400.
      // Signed above into the V4 payload; the backend enforces totalFee ≤ max.
      maxTotalFeeLamports: maxTotalFee.toString(),
      assertion: {
        id: a.credentialId,
        signature: b64url(a.signature),
        authenticatorData: b64url(a.authenticatorData),
        clientDataJSON: b64url(a.clientDataJSON),
      },
    });
    return res.data;
  }

  /**
   * Credential lifecycle rotation (V2): the replacement credential must already be
   * registered (via the approval flow). The CURRENT key signs the rotation
   * authorization; the server submits it and revokes the old credential only after
   * the chain confirms the new authority.
   */
  async rotate(input: RotateInput, opts?: { expectedPid?: string }): Promise<{ signature: string; status: "confirmed" | "pending" }> {
    if (!this.passkeySigner) return this.viaPopup("rotate", input, opts);
    const pid = await this.pid();
    const credsRes = await this.api.get<Authority[]>("/v1/credentials");
    if (!credsRes.ok || isApiError(credsRes.data) || !Array.isArray(credsRes.data)) {
      throw new Error("No passkey registered");
    }
    const creds = credsRes.data as Authority[];
    const oldCred = input.oldCredentialId
      ? creds.find((c) => c.credentialId === input.oldCredentialId)
      : creds.find((c) => c.credentialId != null);
    const newCred = creds.find((c) => c.credentialId === input.newCredentialId);
    if (!oldCred?.credentialId) throw new Error("Current credential not found");
    if (!newCred?.credentialId) throw new Error("Replacement credential is not registered — register it first");
    const newKey = b64urlToBytes(newCred.publicKey);
    const adapter = await this.solana();
    const nonce = await adapter.getNonce(pid);
    const chainTime = await adapter.chainTime();
    const expiry = Math.floor(chainTime) + 300;
    const payload = await buildUpdateAuthorityPayloadV3(pidToSeed32(pid), nonce, newKey, expiry);
    const a = await this.signer().sign(payload, { allowCredentialId: oldCred.credentialId });
    const res = await this.api.post<{ signature: string; status: "confirmed" | "pending" }>("/v1/wallet/rotate", {
      oldCredentialId: oldCred.credentialId,
      newCredentialId: newCred.credentialId,
      nonce: nonce.toString(),
      expiry,
      assertion: {
        id: a.credentialId,
        signature: b64url(a.signature),
        authenticatorData: b64url(a.authenticatorData),
        clientDataJSON: b64url(a.clientDataJSON),
      },
    });
    if (!res.ok || "statusCode" in res.data) {
      const msg = (res.data as { message?: string | string[] }).message ?? "Rotation failed";
      throw new Error(Array.isArray(msg) ? msg.join(" ") : msg);
    }
    return res.data as { signature: string; status: "confirmed" | "pending" };
  }

  /** Current activation status of the smart account. */
  async activation(): Promise<ActivationView | ApiError> {
    const res = await this.api.get<ActivationView>(`/v1/account/activation`);
    return res.data;
  }

  /**
   * Active chain fee policy (ANT-730, public, no auth) — the single display
   * source of truth (AC-18). Wallets must render from this instead of
   * hardcoded numbers; settlement stays base units, FX figures informational.
   */
  async feePolicy(): Promise<ChainFeePolicy> {
    const res = await this.api.get<ChainFeePolicy>(`/v1/fee-policy`);
    if (!res.ok || isApiError(res.data)) throw new Error("Failed to load fee policy");
    return res.data;
  }

  /** Live EVM activation view for one chain (ANT-730) — same FeePanel path as SVM. */
  async evmActivation(chainReference: string): Promise<EvmActivationView | ApiError> {
    const res = await this.api.get<EvmActivationView>(`/v1/account/evm/${encodeURIComponent(chainReference)}/activation`);
    return res.data;
  }

  /**
   * Record an executed transaction against a pending intent
   * (POST /v1/wallet/transactions/submit, ANT-39/ANT-41 slice).
   * Sends the optional `chain` echo (same shape as the 2xx echo) so the
   * server can derive `network` server-side; keeps the legacy `network`
   * field for compat (`chain` wins server-side). When the caller omits
   * `chain`, the SDK best-effort resolves the selected cluster reference
   * from the registry and includes it; when the registry is unreachable it
   * omits `chain` (legacy path, unchanged behavior).
   */
  async submitTransaction(input: SubmitTransactionInput): Promise<WalletTransaction | ApiError> {
    let chain = input.chain;
    if (!chain) {
      const ref = await this.selectedSolanaReference();
      if (ref) chain = buildChainEcho(ref);
    }
    const body: Record<string, unknown> = { intentId: input.intentId, txHash: input.txHash };
    if (input.network !== undefined) body.network = input.network;
    if (chain) body.chain = chain;
    const res = await this.api.post<WalletTransaction>("/v1/wallet/transactions/submit", body);
    return res.data;
  }

  /**
   * On-chain activity history: fetches confirmed signatures for the smart-account address and
   * each token ATA, parses new ones into WalletTransaction rows, and merges them into the
   * local cache (newest first). On RPC failure the cache is returned so the UI still works.
   */
  private historyFlights = new Map<string, Promise<WalletTransaction[]>>();
  private historyReads = new Map<string, { at: number; rows: WalletTransaction[] }>();
  private async historyScope(): Promise<{ account: string; linked: string[]; scope: string }> {
    const smart = await this.smartAccountAddress();
    const linked = await this.linkedSolanaAddresses();
    const owners = [...new Set([...(smart ? [smart] : []), ...linked])];
    const scope = `v3:${this.api.networkMode?.() ?? "mainnet"}:solana:${smart ?? (owners.join(",") || "none")}`;
    return { account: smart ?? "", linked, scope };
  }
  async cachedHistory(): Promise<WalletTransaction[]> {
    const epoch = cacheGeneration();
    const { scope } = await this.historyScope();
    const rows = (await this.historyStore.get(scope)) ?? [];
    if (epoch !== cacheGeneration()) throw new Error("Wallet session changed");
    return rows;
  }
  async history(limit = 30, options: { force?: boolean } = {}): Promise<WalletTransaction[]> {
    const epoch = cacheGeneration();
    const { account, linked, scope } = await this.historyScope();
    const key = `${epoch}:${scope}`;
    const hit = this.historyReads.get(key);
    if (!options.force && hit && Date.now() - hit.at < 10_000) return hit.rows;
    const pending = this.historyFlights.get(key);
    if (pending) return pending;
    const task = this.syncHistory(account, linked, scope, Math.min(100, Math.max(1, Math.floor(limit))), epoch).catch(async (error) => {
      if (epoch !== cacheGeneration()) throw error;
      return (await this.historyStore.get(scope)) ?? [];
    }).then((rows) => {
      if (epoch !== cacheGeneration()) throw new Error("Wallet session changed");
      this.historyReads.clear();
      this.historyReads.set(key, { at: Date.now(), rows });
      return rows;
    }).finally(() => this.historyFlights.delete(key));
    this.historyFlights.set(key, task);
    return task;
  }
  /**
   * Solana addresses of every linked external wallet. Best effort: a failed
   * read leaves history on the smart account instead of failing the sync.
   */
  private async linkedSolanaAddresses(): Promise<string[]> {
    try {
      const res = await this.api.get<LinkedWallet[]>("/v1/auth/wallet");
      if (!res.ok || !Array.isArray(res.data)) return [];
      return (res.data as LinkedWallet[])
        .filter((w) => w.namespace === "solana" && !!w.address)
        .map((w) => w.address);
    } catch {
      return [];
    }
  }
  private async syncHistory(account: string, linked: string[], scope: string, limit: number, epoch: number): Promise<WalletTransaction[]> {
    const cached = (await this.historyStore.get(scope)) ?? [];
    // Every wallet the identity connected, not just its smart account: a buy
    // on a Phantom address still belongs to the same person's history.
    const owners = [...new Set([...(account ? [account] : []), ...linked.filter((a) => a !== account)])];
    if (owners.length === 0) return cached;
    const state: HistorySyncState = (await this.historyStore.getSync?.(scope)) ?? { watchers: {} };
    const next = structuredClone(state);
    const adapter = await this.solana();
    const tokens = account ? await this.tokens().catch(() => []) : [];
    // Linked wallets' token accounts, so their SPL activity is watched too.
    const linkedTokens = await parallel(owners.filter((a) => a !== account), 2, async (owner) => {
      try {
        return (await adapter.getTokenBalancesOf(owner)).map((t) => t.account);
      } catch {
        return [];
      }
    });
    const watchers = [...new Set([...owners, ...tokens.map((t) => t.account), ...linkedTokens.flat(), ...Object.keys(state.watchers)])];
    const signatures = new Set<string>();
    // Each account has independent forward and backward cursors. Closed ATAs remain watched.
    await parallel(watchers, 4, async (address) => {
      const old = state.watchers[address] ?? {};
      const cursor = { ...old };
      try {
        const page = await adapter.getHistory(address, limit, { before: old.pendingBefore, until: old.head });
        for (const item of page) if (item.err === null) signatures.add(item.signature);
        if (!old.head) {
          cursor.head = page[0]?.signature;
          cursor.before = page[page.length - 1]?.signature;
          cursor.done = page.length < limit;
        } else if (page.length === limit) {
          cursor.pendingHead = old.pendingHead ?? page[0]?.signature;
          cursor.pendingBefore = page[page.length - 1]?.signature;
        } else {
          cursor.head = old.pendingHead ?? page[0]?.signature ?? old.head;
          delete cursor.pendingBefore;
          delete cursor.pendingHead;
        }
        if (old.head && old.before && !old.done) {
          const older = await adapter.getHistory(address, limit, { before: old.before });
          for (const item of older) if (item.err === null) signatures.add(item.signature);
          cursor.before = older[older.length - 1]?.signature ?? old.before;
          cursor.done = older.length < limit;
        }
        next.watchers[address] = cursor;
      } catch { /* Preserve this account's cursor for retry. */ }
    });
    const known = new Set(cached.map((t) => t.txHash ?? t.id.split(":")[0]));
    let complete = true;
    const fresh = await parallel([...signatures].filter((s) => !known.has(s)), 4, async (signature) => {
      try {
        const tx = await adapter.parseTransaction(signature);
        if (!tx) { complete = false; return []; }
        // Parsed once, matched per owned address (a token owner need not be an
        // account key, so every owner is considered).
        return owners.flatMap((owner) => parseTx(tx, owner, this.api.networkMode?.() ?? "mainnet"));
      } catch { complete = false; return []; }
    });
    if (epoch !== cacheGeneration()) throw new Error("Wallet session changed");
    const merged = mergeHistory(cached, fresh.flat());
    await this.historyStore.set(scope, merged);
    if (complete) await this.historyStore.setSync?.(scope, next);
    return merged;
  }
  async activity(id: string): Promise<WalletTransaction | undefined> {
    return (await this.cachedHistory()).find((t) => t.id === id);
  }

}

/** Parse a parsed on-chain transaction into one or more WalletTransaction rows. */
export function parseTx(tx: ParsedTx, smartAccount: string, network = "mainnet"): WalletTransaction[] {
  if (tx.err !== null || tx.blockTime === null) return [];
  const createdAt = tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : new Date().toISOString();
  const base = {
    chain: "solana",
    network,
    txHash: tx.signature,
    status: "confirmed" as const,
    confirmedAt: createdAt,
    intentId: null,
    createdAt,
  };

  const ownIdx = tx.accountKeys.findIndex((k) => k === smartAccount);
  const rows: WalletTransaction[] = [];

  const solDelta = ownIdx >= 0 && tx.preBalances && tx.postBalances
    ? (tx.postBalances[ownIdx] ?? 0) - (tx.preBalances[ownIdx] ?? 0)
    : 0;

  // Net delta per mint across the smart-account-owned ATAs (+ divisors).
  const byMint = new Map<string, bigint>();
  const decimals = new Map<string, number>([["SOL", 9]]);
  for (const pre of tx.preTokenBalances ?? []) {
    if (pre.owner === smartAccount) {
      byMint.set(pre.mint, (byMint.get(pre.mint) ?? 0n) - BigInt(pre.amount));
      decimals.set(pre.mint, pre.decimals);
    }
  }
  for (const post of tx.postTokenBalances ?? []) {
    if (post.owner === smartAccount) {
      byMint.set(post.mint, (byMint.get(post.mint) ?? 0n) + BigInt(post.amount));
      decimals.set(post.mint, post.decimals);
    }
  }

  // Value moved, fee excluded: a wallet that only paid the fee for an inbound
  // token transfer did not trade anything.
  const feePaid = tx.accountKeys[0] === smartAccount ? (tx.fee ?? 0) : 0;
  const legs = [
    { asset: "SOL", delta: BigInt(solDelta + feePaid) },
    ...[...byMint].map(([asset, delta]) => ({ asset, delta })),
  ].filter((leg) => leg.delta !== 0n);
  const paid = legs.filter((leg) => leg.delta < 0n);
  const gained = legs.filter((leg) => leg.delta > 0n);

  if (paid.length > 0 && gained.length > 0) {
    // One transaction moved value both ways: that is a trade. Every gained leg
    // was bought, every paid leg was sold — both sides matter, because the
    // token detail of the paying asset must read "Sell" too.
    // shortcut: the first leg of the opposite side prices the trade (multi-asset payments show one counter), add per-leg pairs when a DEX needs it.
    const trade = (leg: { asset: string; delta: bigint }, direction: "in" | "out", counter: { asset: string; delta: bigint }) => ({
      ...base,
      // Same ids the single-direction rows use, so a re-parse replaces them.
      id: leg.asset === "SOL" ? tx.signature : `${tx.signature}:${leg.asset}`,
      type: "TRADE" as const,
      amount: (leg.delta < 0n ? -leg.delta : leg.delta).toString(),
      asset: leg.asset,
      direction,
      counterparty: counterpartyOf(tx, smartAccount, direction) ?? null,
      trade: { asset: counter.asset, amount: (counter.delta < 0n ? -counter.delta : counter.delta).toString(), decimals: decimals.get(counter.asset) ?? 0 },
    });
    for (const leg of gained) rows.push(trade(leg, "in", paid[0]));
    for (const leg of paid) rows.push(trade(leg, "out", gained[0]));
    return rows;
  }

  if (solDelta !== 0) {
    const activated = (tx.logs ?? []).some((l) => l.includes("PeridotEvent::AccountActivated"));
    rows.push({
      ...base,
      id: tx.signature,
      type: activated ? "ACTIVATION" : solDelta > 0 ? "DEPOSIT" : "WITHDRAW",
      amount: String(Math.abs(solDelta)),
      asset: "SOL",
      direction: solDelta > 0 ? "in" : "out",
      counterparty: counterpartyOf(tx, smartAccount, solDelta > 0 ? "in" : "out") ?? null,
    });
    // SOL and token legs can coexist (e.g. account creation).
  }

  for (const [mint, delta] of byMint) {
    if (delta === 0n) continue;
    rows.push({ ...base, id: `${tx.signature}:${mint}`, type: delta > 0n ? "DEPOSIT" : "WITHDRAW", amount: (delta < 0n ? -delta : delta).toString(), asset: mint, direction: delta > 0n ? "in" : "out", counterparty: null });
  }
  return rows;
}

/** Find the counterparty (the address that moved the opposite way from the smart account). */
function counterpartyOf(tx: ParsedTx, smartAccount: string, direction: "in" | "out"): string | null {
  if (!tx.preBalances || !tx.postBalances) return null;
  let best: string | null = null;
  let bestDelta = 0;
  for (let i = 0; i < tx.accountKeys.length; i++) {
    const addr = tx.accountKeys[i];
    if (addr === smartAccount || addr === "11111111111111111111111111111111") continue;
    const delta = (tx.postBalances[i] ?? 0) - (tx.preBalances[i] ?? 0);
    // "in" money came from the account that decreased the most (the sender);
    // "out" money went to the account that increased the most (the recipient).
    if (direction === "in" ? delta < bestDelta : delta > bestDelta) {
      bestDelta = delta;
      best = addr;
    }
  }
  return best;
}

/** Merge durable rows by event id; display limits never delete history. */
function mergeHistory(cached: WalletTransaction[], fresh: WalletTransaction[]): WalletTransaction[] {
  const merged = new Map<string, WalletTransaction>();
  for (const t of fresh) merged.set(t.id, t);
  for (const t of cached) if (!merged.has(t.id)) merged.set(t.id, t);
  const byTime = [...merged.values()].sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
  return byTime;
}
async function parallel<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  let index = 0;
  const result: R[] = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (index < items.length) { const i = index++; result[i] = await fn(items[i]); }
  }));
  return result;
}
