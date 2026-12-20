// Agent payment review: the terms the assistant asked for, bound to the
// signed-in PID. Approving freezes the displayed version + digest on the API
// and then runs the existing wallet signing ceremony (inline passkey relayer
// withdrawal for a Solana PeridotID smart account, injected wallet prompt for a
// linked external wallet). Nothing signs before the user approves.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirm } from "@ui-sdk/react/alert-dialog";
import type {
  AgentPaymentDetailView,
  AgentPaymentReceipt,
  AgentPaymentSigningPlan,
  AgentPaymentView,
  ChainAccount,
  LinkedWallet,
} from "@peridotvault/pid-types";
import { SOLANA_DECIMALS, type NormalizedFeeQuote } from "@peridotvault/pid-sdk-js";
import { usePeridot } from "../../shared/app/AppContext";
import { API_BASE_URL } from "../../shared/app/config";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { Card } from "../../shared/components/ui/Card";
import { DetailRow } from "../../shared/components/ui/DetailRow";
import { AmountRow } from "../../shared/components/ui/AmountRow";
import { Label } from "../../shared/components/ui/Label";
import { UIButton } from "../../shared/components/ui/UIButton";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { Retry } from "../../shared/components/ui/Retry";
import { SkeletonBlock, SkeletonStatus } from "../../shared/components/ui/Skeleton";
import { fmtDate } from "../../shared/data/format";
import { getNetworkMode } from "../../shared/data/networkMode";
import { getCachedChains, refreshRegistryChains } from "../../shared/data/selectedChains";
import { FeePanel } from "../../feat/chain/components/FeePanel";
import { useQuoteCountdown } from "../../feat/chain/hooks/useQuoteCountdown";
import {
  connectMetaMaskWallet,
  connectPhantomWallet,
  couldSignWith,
  preparePhantomTransfer,
  sendMetaMaskTransaction,
  sendPhantomTransaction,
} from "../../feat/chain/utils/externalSend";
import { PaymentStatusChip } from "../../feat/agent/components/PaymentStatusChip";
import {
  agentPaymentErrorMessage,
  buildAbandonDispatchRequest,
  buildApproveRequest,
  buildDispatchCheckRequest,
  buildDispatchRequest,
  buildRejectRequest,
  canApprove,
  canReject,
  classifySource,
  formatAssetAmount,
  isAgentPaymentExpired,
  isDefinitivePreSignRejection,
  isTrackingStatus,
  prepareSigning,
  privacyModeInfo,
  receiptDisplay,
  reviewAssets,
  shouldFetchReceipt,
  shouldRefetchPayment,
  signatureResultFromError,
  signingPlanFor,
  signingSupport,
  statusLabel,
  submissionFromSignature,
  type AssetMetadata,
} from "../../feat/agent/utils/agentPaymentsModel";
import {
  AgentPaymentsApiError,
  abandonAgentPaymentDispatch,
  approveAgentPayment,
  checkAgentPaymentDispatch,
  claimAgentPaymentDispatch,
  getAgentPayment,
  getAgentPaymentReceipt,
  rejectAgentPayment,
  submitAgentPayment,
  toAgentPaymentFailure,
} from "../../feat/agent/utils/agentPaymentsApi";
import {
  clearPendingAgentAction,
  readPendingAgentAction,
  savePendingAgentAction,
} from "../../feat/agent/utils/agentPendingActions";
import { loadAssetMetadata } from "../../feat/agent/utils/agentAssetCatalog";

/** Trim the middle of a long address for glanceable labels (full value shown in the detail rows). */
function shortAddress(address: string): string {
  if (!address || address.length <= 14) return address;
  return `${address.slice(0, 6)}…${address.slice(-6)}`;
}

function amountModeCopy(mode: "exact_in" | "exact_out"): string {
  return mode === "exact_in"
    ? "Exact source amount — the recipient amount can vary above the minimum."
    : "Exact recipient amount — the source debit is capped at the amount shown.";
}

type Action = null | "reject" | "approving" | "signing" | "submitting";
type SigningPhase = "idle" | "fee" | "passkey" | "external" | "submitting";

export function AgentPaymentReview({
  id,
  onDone,
  onOpenInbox,
}: {
  id: string | null;
  onDone: () => void;
  onOpenInbox?: () => void;
}) {
  const { peridot } = usePeridot();
  const [payment, setPayment] = useState<AgentPaymentDetailView | null>(null);
  const [meta, setMeta] = useState<AssetMetadata>({ chains: [], tokens: [] });
  const [accounts, setAccounts] = useState<ChainAccount[] | null>(null);
  const [wallets, setWallets] = useState<LinkedWallet[] | null>(null);
  const [ownerPid, setOwnerPid] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<ReturnType<typeof toAgentPaymentFailure> | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [signingPhase, setSigningPhase] = useState<SigningPhase>("idle");
  const [feeQuote, setFeeQuote] = useState<NormalizedFeeQuote | null>(null);
  const [feeMeta, setFeeMeta] = useState<{ symbol: string; decimals: number }>({
    symbol: "SOL",
    decimals: SOLANA_DECIMALS,
  });
  const [activePlan, setActivePlan] = useState<AgentPaymentSigningPlan | null>(null);
  const [receipt, setReceipt] = useState<AgentPaymentReceipt | null>(null);
  const [receiptFailure, setReceiptFailure] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const feeDecisionRef = useRef<((ok: boolean) => void) | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      feeDecisionRef.current?.(false);
      feeDecisionRef.current = null;
    };
  }, []);

  const loadReceipt = useCallback(
    async (view: AgentPaymentView) => {
      if (!shouldFetchReceipt(view.status)) {
        setReceipt(null);
        setReceiptFailure(null);
        return;
      }
      try {
        const r = await getAgentPaymentReceipt(peridot, view.id);
        if (!mountedRef.current) return;
        setReceipt(r);
        setReceiptFailure(null);
      } catch (e) {
        if (!mountedRef.current) return;
        setReceipt(null);
        setReceiptFailure(agentPaymentErrorMessage(toAgentPaymentFailure(e)));
      }
    },
    [peridot],
  );

  /**
   * Finish a durable pending action for this payment (returned tx hash attach
   * or definitive pre-signature reject). Never discards a hash: a transient
   * failure leaves the action stored for the next load/refresh.
   */
  const flushPendingFor = useCallback(
    async (view: AgentPaymentView) => {
      const pending = readPendingAgentAction(view.id);
      if (!pending) return false;
      if (pending.kind === "abandon" && view.status !== "submitting") {
        clearPendingAgentAction(view.id);
        return true;
      }
      if (
        pending.kind === "submit" &&
        (view.chainTxHash === pending.request.chainTxHash ||
          ["submitted", "settling", "completed", "refunded", "reconciliation_required", "failed"].includes(view.status))
      ) {
        clearPendingAgentAction(view.id);
        return true;
      }
      try {
        if (pending.kind === "submit") {
          const updated = await submitAgentPayment(peridot, view.id, pending.request);
          clearPendingAgentAction(view.id);
          if (mountedRef.current) {
            setPayment((prev) => (prev ? { ...prev, ...updated } : prev));
            setNotice("Submitted. PeridotID is tracking settlement — a pending payment is not a receipt.");
          }
          return true;
        }
        const updated = await abandonAgentPaymentDispatch(peridot, view.id, pending.request);
        clearPendingAgentAction(view.id);
        if (mountedRef.current) {
          setPayment((prev) => (prev ? { ...prev, ...updated } : prev));
          setNotice("Signing was cancelled before anything was signed.");
        }
        return true;
      } catch (e) {
        const failure = toAgentPaymentFailure(e);
        // Reconcile a moot action against fresh server state before surfacing.
        if (failure.code === "conflict" || failure.code === "not_found") {
          try {
            const fresh = await getAgentPayment(peridot, view.id);
            const settled =
              pending.kind === "submit"
                ? fresh.chainTxHash === pending.request.chainTxHash
                : fresh.status !== "submitting";
            if (settled) {
              clearPendingAgentAction(view.id);
              if (mountedRef.current) setPayment((prev) => (prev ? { ...prev, ...fresh } : prev));
              return true;
            }
          } catch {
            /* keep the pending action for a later attempt */
          }
        }
        if (mountedRef.current) setActionError(agentPaymentErrorMessage(failure));
        return false;
      }
    },
    [peridot],
  );

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!id) {
        setLoading(false);
        return;
      }
      if (!opts?.silent) setLoading(true);
      try {
        const view = await getAgentPayment(peridot, id);
        const [me, accs, lws, nextMeta] = await Promise.all([
          peridot.identity.me().catch(() => null),
          peridot.wallet
            .me()
            .then((r) => (Array.isArray(r) ? (r as ChainAccount[]) : null))
            .catch(() => null),
          peridot.auth
            .wallets()
            .then((r) => (Array.isArray(r) ? (r as LinkedWallet[]) : null))
            .catch(() => null),
          loadAssetMetadata(peridot, [view.source.asset, view.destination.asset, view.quote.feeAsset]).catch(
            () => ({ chains: [], tokens: [] }),
          ),
        ]);
        if (!mountedRef.current) return;
        setPayment(view);
        if (me && typeof me === "object" && !("statusCode" in me)) {
          const pid = (me as { pid?: string }).pid;
          if (typeof pid === "string") setOwnerPid(pid);
        }
        setAccounts(accs);
        setWallets(lws);
        setMeta(nextMeta);
        setLoadFailure(null);
        void loadReceipt(view);
        void flushPendingFor(view);
      } catch (e) {
        if (!mountedRef.current) return;
        setLoadFailure(toAgentPaymentFailure(e));
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    },
    [id, peridot, loadReceipt, flushPendingFor],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!payment || (payment.status !== "pending_approval" && payment.status !== "approved")) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [payment?.status, payment?.id]);

  // Bounded, backed-off refresh while a submitted payment is in flight.
  useEffect(() => {
    if (!payment || !isTrackingStatus(payment.status) || action !== null) return;
    let attempts = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (delay: number) => {
      timer = setTimeout(() => {
        if (stopped) return;
        attempts += 1;
        if (attempts > 20) return;
        void load({ silent: true });
        schedule(attempts < 6 ? 6000 : 15000);
      }, delay);
    };
    schedule(5000);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [payment?.status, payment?.id, action, load]);

  const quoteCountdown = useQuoteCountdown(feeQuote);

  const assets = useMemo(() => (payment ? reviewAssets(payment, meta) : null), [payment, meta]);
  const sourceInfo = useMemo(
    () => (payment ? classifySource(payment.source, accounts, wallets) : null),
    [payment, accounts, wallets],
  );
  const privacy = payment ? privacyModeInfo(payment.privacyMode) : null;
  const receiptView = receipt ? receiptDisplay(receipt, meta) : null;
  const expired = payment ? isAgentPaymentExpired(payment, nowMs) : false;
  const support = payment
    ? signingSupport(payment, accounts, wallets, {
        hasEvmProvider: typeof window !== "undefined" && couldSignWith("evm"),
        hasSolanaProvider: typeof window !== "undefined" && couldSignWith("solana"),
      })
    : null;
  const resumePlan = payment ? signingPlanFor(payment, nowMs) : null;
  const busy = action !== null;
  const approvable = payment ? canApprove(payment, nowMs) : false;
  const rejectable = payment ? canReject(payment, nowMs) : false;
  const planForSheet = activePlan ?? resumePlan;

  const handleFailure = useCallback(
    (e: unknown) => {
      const failure = toAgentPaymentFailure(e);
      setActionError(agentPaymentErrorMessage(failure));
      if (shouldRefetchPayment(failure)) void load({ silent: true });
    },
    [load],
  );

  const verifyOwner = async (): Promise<boolean> => {
    try {
      const me = await peridot.identity.me();
      if (!me || typeof me !== "object" || "statusCode" in me) {
        setActionError("Couldn't verify your PeridotID session. Try again.");
        return false;
      }
      const pid = (me as { pid?: string }).pid;
      if (ownerPid && pid !== ownerPid) {
        setActionError(
          "This payment was opened under a different PeridotID account. Switch back to the account that owns it to continue.",
        );
        return false;
      }
      return true;
    } catch {
      setActionError("Couldn't verify your PeridotID session. Try again.");
      return false;
    }
  };

  /**
   * Attach a returned hash. Stores the request durably BEFORE the POST so a
   * lost/refused attach retries with the post-claim version and never discards
   * the transaction hash (H2.2).
   */
  const attachSubmission = async (
    view: AgentPaymentView,
    signed: { chain: "evm" | "solana"; chainReference?: string; txHash: string },
  ) => {
    const decision = submissionFromSignature(view, { outcome: "signed", ...signed });
    if (decision.kind === "none") {
      setActionError(decision.message);
      await load({ silent: true });
      return;
    }
    setAction("submitting");
    setSigningPhase("submitting");
    savePendingAgentAction(view.id, { kind: "submit", request: decision.request });
    await flushPendingFor(view);
  };

  /** Claim dispatch exactly once before ANY signer (passkey or extension). */
  const claimExternalDispatch = async (view: AgentPaymentView): Promise<AgentPaymentView | null> => {
    const req = buildDispatchRequest(view, Date.now());
    if (!req) {
      setActionError("This payment can't be dispatched — refresh and review it again. Nothing was signed.");
      await load({ silent: true });
      return null;
    }
    const claimed = await claimAgentPaymentDispatch(peridot, view.id, req);
    if (!mountedRef.current) return null;
    setPayment((prev) => (prev ? { ...prev, ...claimed.payment } : prev));
    return claimed.payment;
  };

  /** Live claim-bound policy check immediately before a signer request (after all waits). */
  const checkClaimPolicy = async (claimed: AgentPaymentView): Promise<void> => {
    const req = buildDispatchCheckRequest(claimed.dispatchClaimId);
    if (!req) throw new Error("This payment isn't reserved for signing — nothing was signed.");
    await checkAgentPaymentDispatch(peridot, claimed.id, req);
  };

  /** Durable definitive pre-signature rejection: closes the claim as failed. */
  const abandonClaim = async (claimed: AgentPaymentView): Promise<boolean> => {
    const req = buildAbandonDispatchRequest(claimed);
    if (!req) return false;
    savePendingAgentAction(claimed.id, { kind: "abandon", request: req });
    return flushPendingFor(claimed);
  };

  // Every funding route reserves the dispatch claim first (before fee review /
  // any extension or passkey prompt), runs the claim-bound live policy check
  // immediately before the signer request (after connect/chain-switch waits),
  // and attaches the returned hash durably. Boundary: once the signer has run
  // and broadcast, a later policy change cannot recall the chain transaction.
  const runSigning = async (view: AgentPaymentView, plan: AgentPaymentSigningPlan) => {
    const prepared = prepareSigning(view, plan, accounts, wallets, {
      hasEvmProvider: typeof window !== "undefined" && couldSignWith("evm"),
      hasSolanaProvider: typeof window !== "undefined" && couldSignWith("solana"),
      nowMs: Date.now(),
    });
    if (!prepared.ok) {
      setActionError(prepared.message);
      await load({ silent: true });
      return;
    }
    setActivePlan(plan);
    setAction("signing");
    setActionError(null);
    let claimed: AgentPaymentView | null = null;
    let signerInvoked = false;
    try {
      if (prepared.mode === "smart_solana") {
        const current = await claimExternalDispatch(view);
        if (!current) return;
        claimed = current;
        setFeeMeta({ symbol: "SOL", decimals: SOLANA_DECIMALS });
        signerInvoked = true;
        // SDK quotes the fee, runs onQuote, checks /dispatch/check right
        // before the passkey signer, then submits with the pre-signature claim.
        const result = await peridot.wallet.withdraw(
          {
            amount: prepared.amount,
            asset: prepared.withdrawAsset,
            to: prepared.to,
            ...(prepared.withdrawAsset === "SOL" ? {} : { depositAddress: prepared.to }),
            agentPaymentIntentId: current.id,
            agentPaymentVersion: current.version,
            agentPaymentClaimId: current.dispatchClaimId as string,
            agentPaymentExpiresAt: plan.expiresAt,
          },
          {
            onQuote: (quote) =>
              new Promise<boolean>((resolve) => {
                if (!mountedRef.current) {
                  resolve(false);
                  return;
                }
                setSigningPhase("fee");
                setFeeQuote(quote);
                feeDecisionRef.current = resolve;
              }),
          },
        );
        setFeeQuote(null);
        setSigningPhase("submitting");
        await attachSubmission(current, { chain: "solana", txHash: result.signature });
      } else if (prepared.mode === "smart_evm") {
        const current = await claimExternalDispatch(view);
        if (!current) return;
        claimed = current;
        const chainRow = meta.chains.find(
          (c) => c.namespace === "eip155" && c.reference === prepared.chainReference,
        );
        setFeeMeta({
          symbol: chainRow?.nativeSymbol ?? "native",
          decimals: chainRow?.decimals ?? 18,
        });
        signerInvoked = true;
        const result = await peridot.wallet.evmExecute(
          {
            chainReference: prepared.chainReference,
            to: prepared.to,
            value: prepared.value,
            data: prepared.data,
            agentPaymentIntentId: current.id,
            agentPaymentVersion: current.version,
            agentPaymentClaimId: current.dispatchClaimId as string,
            agentPaymentExpiresAt: plan.expiresAt,
          },
          {
            onQuote: (quote) =>
              new Promise<boolean>((resolve) => {
                if (!mountedRef.current) {
                  resolve(false);
                  return;
                }
                setSigningPhase("fee");
                setFeeQuote(quote);
                feeDecisionRef.current = resolve;
              }),
          },
        );
        setFeeQuote(null);
        setSigningPhase("submitting");
        await attachSubmission(current, {
          chain: "evm",
          chainReference: prepared.chainReference,
          txHash: result.txHash,
        });
      } else if (prepared.mode === "external_evm") {
        // Claim BEFORE any extension prompt; connect + chain switch first,
        // then the live policy check, then the signing request.
        const current = await claimExternalDispatch(view);
        if (!current) return;
        claimed = current;
        setSigningPhase("external");
        await connectMetaMaskWallet({
          reference: prepared.reference,
          from: prepared.from,
          providerCode: prepared.providerCode,
        });
        await checkClaimPolicy(current);
        signerInvoked = true;
        const txHash = await sendMetaMaskTransaction({
          from: prepared.from,
          to: prepared.to,
          amount: prepared.amount,
          ...(prepared.contract ? { contract: prepared.contract } : {}),
          providerCode: prepared.providerCode,
        });
        setSigningPhase("submitting");
        await attachSubmission(current, { chain: "evm", chainReference: prepared.reference, txHash });
      } else {
        let chains = getCachedChains();
        if (!chains) chains = await refreshRegistryChains(API_BASE_URL).catch(() => []);
        const chainRow =
          (chains ?? []).find((c) => `${c.namespace}:${c.reference}` === prepared.chain) ??
          (chains ?? []).find((c) => c.namespace === "solana" && c.isTestnet === (getNetworkMode() === "testnet"));
        if (!chainRow?.rpcUrls?.length) {
          setActionError("No Solana RPC is configured for this source chain — nothing was sent.");
          return;
        }
        // Claim BEFORE the Phantom connection prompt; connect/chain wait first,
        // then a FRESH blockhash transaction, live policy check + deadline
        // margin, and only then the signing request (H3/M3).
        const current = await claimExternalDispatch(view);
        if (!current) return;
        claimed = current;
        setSigningPhase("external");
        await connectPhantomWallet(prepared.from);
        const preparedTx = await preparePhantomTransfer({
          rpcUrl: chainRow.rpcUrls,
          from: prepared.from,
          to: prepared.to,
          amount: prepared.amount,
          depositAddress: prepared.to,
          ...(prepared.mint ? { mint: prepared.mint } : {}),
        });
        await checkClaimPolicy(current);
        signerInvoked = true;
        const signature = await sendPhantomTransaction(preparedTx.transaction);
        setSigningPhase("submitting");
        await attachSubmission(current, { chain: "solana", txHash: signature });
      }
    } catch (e) {
      if (!mountedRef.current) return;
      setFeeQuote(null);
      setSigningPhase("idle");
      // Proven pre-signature failure (or rejection before any signature/tx):
      // close the claimed attempt as failed so no fresh debit is possible and
      // pending quota is released. Only definitive rejections qualify; after a
      // signer ran, timeouts/unknown outcomes stay submitting for reconciliation.
      if (claimed && (!signerInvoked || isDefinitivePreSignRejection(e))) {
        const message =
          e instanceof AgentPaymentsApiError
            ? agentPaymentErrorMessage(toAgentPaymentFailure(e))
            : signatureResultFromError(e).message;
        setNotice(message);
        await abandonClaim(claimed);
        return;
      }
      if (e instanceof AgentPaymentsApiError) {
        setActionError(agentPaymentErrorMessage(toAgentPaymentFailure(e)));
        await load({ silent: true });
        return;
      }
      const result = signatureResultFromError(e);
      if (result.outcome === "cancelled" || result.outcome === "rejected") {
        setNotice(result.message);
      } else {
        setActionError(result.message);
      }
      await load({ silent: true });
    }
  };

  const reject = async () => {
    if (!payment) return;
    const req = buildRejectRequest(payment, Date.now());
    if (!req) return;
    if (
      !(await confirm({
        title: "Reject this payment request?",
        description: "The request closes and nothing is signed or sent.",
        confirmLabel: "Reject request",
      }))
    )
      return;
    setAction("reject");
    setActionError(null);
    setNotice(null);
    try {
      if (!(await verifyOwner())) return;
      const updated = await rejectAgentPayment(peridot, payment.id, req);
      if (!mountedRef.current) return;
      setPayment((prev) => (prev ? { ...prev, ...updated } : prev));
      setNotice("Payment request rejected. Nothing was signed or sent.");
      await load({ silent: true });
    } catch (e) {
      handleFailure(e);
    } finally {
      if (mountedRef.current) setAction(null);
    }
  };

  const approve = async () => {
    if (!payment) return;
    const req = buildApproveRequest(payment, Date.now());
    if (!req) return;
    setAction("approving");
    setActionError(null);
    setNotice(null);
    try {
      if (!(await verifyOwner())) return;
      const res = await approveAgentPayment(peridot, payment.id, req);
      if (!mountedRef.current) return;
      setPayment((prev) => (prev ? { ...prev, ...res.payment } : prev));
      await runSigning(res.payment, res.signingPlan);
    } catch (e) {
      handleFailure(e);
    } finally {
      if (mountedRef.current) {
        setAction(null);
        setSigningPhase("idle");
        setActivePlan(null);
      }
    }
  };

  const resume = async () => {
    if (!payment) return;
    const plan = signingPlanFor(payment, Date.now());
    if (!plan) {
      setActionError("The funding plan isn't ready to sign — refresh and review again.");
      return;
    }
    setAction("approving");
    setActionError(null);
    setNotice(null);
    try {
      if (!(await verifyOwner())) return;
      await runSigning(payment, plan);
    } finally {
      if (mountedRef.current) {
        setAction(null);
        setSigningPhase("idle");
        setActivePlan(null);
      }
    }
  };

  const approveFeeReview = () => {
    const resolve = feeDecisionRef.current;
    feeDecisionRef.current = null;
    setFeeQuote(null);
    setSigningPhase("passkey");
    resolve?.(true);
  };

  const cancelFeeReview = () => {
    const resolve = feeDecisionRef.current;
    feeDecisionRef.current = null;
    setFeeQuote(null);
    setSigningPhase("idle");
    resolve?.(false);
  };

  if (!id) {
    return (
      <div className="flex flex-1 flex-col">
        <Section className="border-t-0">
          <SectionHead className="flex flex-col gap-4 pb-4 pt-0">
            <PushHeader onBack={onDone} title="Payment request" />
            <p role="alert" className="font-sans text-sm text-danger">
              This link is missing its payment request id.
            </p>
            {onOpenInbox && <UIButton title="All payment requests" onPress={onOpenInbox} />}
          </SectionHead>
        </Section>
      </div>
    );
  }

  if (loading && !payment) {
    return (
      <SkeletonStatus label="Loading payment request" className="flex flex-1 flex-col">
        <Section className="border-t-0">
          <SectionHead className="flex flex-col gap-4 pb-4 pt-0">
            <PushHeader onBack={onDone} title="Payment request" />
            <SkeletonBlock className="h-4 w-2/3" />
            <SkeletonBlock className="h-16" />
          </SectionHead>
        </Section>
        <Section>
          <SectionHead className="flex flex-col gap-3">
            <SkeletonBlock className="h-4 w-1/2" />
            <SkeletonBlock className="h-24" />
            <SkeletonBlock className="h-20" />
          </SectionHead>
        </Section>
      </SkeletonStatus>
    );
  }

  if (!payment) {
    const message = loadFailure
      ? agentPaymentErrorMessage(loadFailure)
      : "This payment request isn't available right now.";
    const canRetry = !loadFailure || loadFailure.code === "network" || loadFailure.code === "throttled";
    return (
      <div className="flex flex-1 flex-col">
        <Section className="border-t-0">
          <SectionHead className="flex flex-col gap-4 pb-4 pt-0">
            <PushHeader onBack={onDone} title="Payment request" />
            <p role="alert" className="font-sans text-sm text-danger">
              {message}
            </p>
            {canRetry && <Retry onPress={() => void load()} label="Retry loading payment request" />}
            {onOpenInbox && <UIButton title="All payment requests" onPress={onOpenInbox} />}
          </SectionHead>
        </Section>
      </div>
    );
  }

  const depositAddress = payment.quote.depositAddress || payment.depositAddress;
  const refundAddress = payment.quote.refundAddress || payment.refundAddress;
  const statusShown = expired ? "expired" : payment.status;
  const walletTestnet = getNetworkMode() === "testnet";
  const envLooksTest = /(test|sandbox|dev|staging)/i.test(payment.environment);
  const environmentMismatch = envLooksTest !== walletTestnet;

  return (
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="flex flex-col gap-4 pb-4 pt-0">
          <PushHeader onBack={onDone} title="Payment request" />
          <div className="flex flex-wrap items-center gap-2">
            <PaymentStatusChip status={statusShown} />
            <span className="font-sans text-xs text-muted-foreground">Request {payment.id.slice(0, 8)}…</span>
          </div>
          <p className="font-sans text-sm text-muted-foreground">
            Your assistant asked to make this payment. Review the terms below — nothing is sent until you approve and sign.
          </p>
        </SectionHead>
      </Section>

      {(notice || actionError || loadFailure) && (
        <Section className={actionError || loadFailure ? "border-t-danger/40 bg-danger/10" : undefined}>
          <SectionHead className="flex flex-col gap-1 py-3">
            {notice && (
              <p role="status" className="font-sans text-sm text-foreground">
                {notice}
              </p>
            )}
            {actionError && (
              <p role="alert" className="font-sans text-sm text-danger">
                {actionError}
              </p>
            )}
            {loadFailure && (
              <p role="alert" className="font-sans text-sm text-danger">
                {agentPaymentErrorMessage(loadFailure)}
              </p>
            )}
          </SectionHead>
        </Section>
      )}

      {environmentMismatch && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            <p role="alert" className="font-sans text-sm text-foreground">
              This payment was created in environment “{payment.environment}” while your wallet is on{" "}
              {walletTestnet ? "Testnet (test money)" : "Mainnet (real money)"}. Check the network before approving.
            </p>
          </SectionHead>
        </Section>
      )}

      {payment.status === "pending_approval" && !approvable && !expired && (
        <Section>
          <SectionHead className="py-3">
            <p role="status" className="font-sans text-sm text-muted-foreground">
              This request isn&apos;t ready to approve yet. Refresh to load its review digest.
            </p>
          </SectionHead>
        </Section>
      )}

      {(expired || payment.status === "reconciliation_required") && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            {expired ? (
              <p role="alert" className="font-sans text-sm text-foreground">
                This payment request has expired. It can&apos;t be approved or signed — ask the assistant to create a new request.
              </p>
            ) : (
              <p role="alert" className="font-sans text-sm text-foreground">
                The outcome of this payment is unresolved and PeridotID is reconciling it. Don&apos;t send funds again — a receipt
                appears only after the provider corroborates delivery or a refund.
              </p>
            )}
          </SectionHead>
        </Section>
      )}

      {isTrackingStatus(payment.status) && (
        <Section>
          <SectionHead className="flex flex-col gap-2 py-3">
            <span className="font-sans text-sm font-medium text-foreground">
              {statusLabel(payment.status)}
            </span>
            <p className="font-sans text-xs text-muted-foreground">
              {payment.chainTxHash
                ? "The funding transfer was broadcast and is waiting for network confirmation. A broadcast transfer can't be cancelled or recalled."
                : payment.status === "submitting"
                  ? "PeridotID claimed dispatch for this payment and is verifying its outcome. It can't be signed or rejected again — PeridotID is reconciling it; don't sign another transfer."
                  : "The provider is processing this payment. Pending settlement is not a receipt."}
            </p>
          </SectionHead>
        </Section>
      )}

      <Section>
        <SectionHead className="flex flex-col gap-3">
          <h2 className="font-sans text-base font-semibold text-foreground">Request from your assistant</h2>
          <Card className="flex flex-col gap-2 px-4 py-3">
            <Label>Requested purpose</Label>
            <p className="select-text whitespace-pre-wrap break-words font-sans text-base text-foreground">
              {payment.purpose}
            </p>
            <span className="font-sans text-xs text-muted-foreground">
              This text was supplied by the requesting assistant. PeridotID doesn&apos;t verify it — read it as untrusted plain text.
            </span>
          </Card>
        </SectionHead>
      </Section>

      {assets && (
        <Section>
          <SectionHead className="flex flex-col gap-3">
            <h2 className="font-sans text-base font-semibold text-foreground">Payment terms</h2>
            <Card className="flex flex-col gap-2 px-4 py-3">
              <AmountRow
                label="You send (maximum debit)"
                value={formatAssetAmount(payment.quote.sourceAmount, assets.source)}
                strong
              />
              <AmountRow
                label="Recipient receives"
                value={formatAssetAmount(payment.quote.destinationAmount, assets.destination)}
              />
              <AmountRow
                label="Minimum recipient receives"
                value={formatAssetAmount(payment.quote.destinationMinAmount, assets.destination)}
              />
              <AmountRow label="Provider fee" value={formatAssetAmount(payment.quote.feeAmount, assets.fee)} />
              <AmountRow
                label="Maximum provider fee"
                value={formatAssetAmount(payment.quote.maxFeeAmount, assets.fee)}
              />
            </Card>
            <p className="font-sans text-xs text-muted-foreground">{amountModeCopy(payment.amounts.amountMode)}</p>

            <Card className="flex flex-col gap-2 px-4 py-3">
              <Label>Recipient (payee)</Label>
              <span className="select-text break-all font-sans text-sm text-foreground">{payment.destination.recipient}</span>
              <span className="font-sans text-xs text-muted-foreground">
                {assets.destination.symbol} on {assets.destination.chainLabel} · {payment.destination.asset}
              </span>
            </Card>

            <Card className="flex flex-col gap-2 border-primary/40 px-4 py-3">
              <Label>Provider deposit address — not the recipient</Label>
              <span className="select-text break-all font-sans text-sm text-foreground">{depositAddress}</span>
              <span className="font-sans text-xs text-muted-foreground">
                Your funding transfer is sent to this provider deposit address. It is not the recipient&apos;s address
                {assets.source.chainLabel ? ` — it's a ${assets.source.chainLabel} address` : ""}. The provider forwards the
                payment to the recipient above.
              </span>
            </Card>
          </SectionHead>
        </Section>
      )}

      <Section>
        <DetailRow label="Requester (client id)" value={payment.clientId} />
        <DetailRow
          label="Source wallet"
          value={sourceInfo ? `${sourceInfo.label} · ${shortAddress(sourceInfo.address)}` : shortAddress(payment.source.address)}
        />
        <DetailRow label="Source address" value={payment.source.address} />
        <DetailRow
          label="Source asset"
          value={
            assets
              ? `${assets.source.symbol} · ${assets.source.chainLabel} · ${payment.source.asset}`
              : payment.source.asset
          }
        />
        <DetailRow label="Destination network" value={assets ? assets.destination.chainLabel : payment.destination.chain} />
        <DetailRow label="Refund address" value={refundAddress} />
        <DetailRow label="Wallet network" value={getNetworkMode() === "testnet" ? "Testnet (test money)" : "Mainnet (real money)"} />
        <DetailRow label="Payment environment" value={payment.environment} />
        <DetailRow label="Provider" value={`${payment.provider} · v${payment.providerVersion}`} />
        <DetailRow label="Quote version" value={payment.quote.quoteVersion || "—"} />
        <DetailRow label="Privacy mode" value={privacy?.label ?? payment.privacyMode} />
        <DetailRow label="Expires" value={fmtDate(payment.expiresAt)} />
        <DetailRow label="Quote expires" value={fmtDate(payment.quoteExpiresAt)} />
        <DetailRow label="Status" value={statusLabel(statusShown)} />
        {payment.approvedAt && <DetailRow label="Approved" value={fmtDate(payment.approvedAt)} />}
        {payment.rejectedAt && <DetailRow label="Rejected" value={fmtDate(payment.rejectedAt)} />}
        {payment.cancelledAt && <DetailRow label="Cancelled" value={fmtDate(payment.cancelledAt)} />}
        {payment.chainTxHash && <DetailRow label="Transaction hash" value={payment.chainTxHash} />}
        {payment.signedOperationRef && <DetailRow label="Signed operation" value={payment.signedOperationRef} />}
      </Section>

      {privacy && (
        <Section>
          <SectionHead className="flex flex-col gap-2">
            <h2 className="font-sans text-base font-semibold text-foreground">Privacy limits</h2>
            <Card className="flex flex-col gap-2 px-4 py-3">
              <Label>{privacy.label}</Label>
              <p className="font-sans text-sm text-muted-foreground">{privacy.detail}</p>
            </Card>
          </SectionHead>
        </Section>
      )}

      {(shouldFetchReceipt(payment.status) || receipt || receiptFailure) && (
        <Section>
          <SectionHead className="flex flex-col gap-3">
            <h2 className="font-sans text-base font-semibold text-foreground">Outcome</h2>
            {receiptView ? (
              <Card className="flex flex-col gap-2 px-4 py-3">
                <Label>{receiptView.title}</Label>
                <AmountRow label="Delivered to recipient" value={receiptView.delivered} />
                <AmountRow label="Refunded to source" value={receiptView.refunded} />
                {receiptView.txRefs.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <Label>Transaction references</Label>
                    {receiptView.txRefs.map((ref) => (
                      <span key={ref} className="select-text break-all font-sans text-xs text-foreground">
                        {ref}
                      </span>
                    ))}
                  </div>
                )}
                <span className="font-sans text-xs text-muted-foreground">
                  Corroborated {fmtDate(receiptView.corroboratedAt)} · {receipt?.provider} v{receipt?.providerVersion}
                </span>
              </Card>
            ) : receiptFailure ? (
              <>
                <p role="alert" className="font-sans text-sm text-danger">
                  {receiptFailure}
                </p>
                <Retry onPress={() => void loadReceipt(payment)} label="Retry loading the receipt" />
              </>
            ) : (
              <p role="status" className="font-sans text-xs text-muted-foreground">
                Loading the corroborated receipt…
              </p>
            )}
          </SectionHead>
        </Section>
      )}

      <Section>
        <SectionHead className="flex flex-col gap-3">
          {action === "signing" && (
            <p role="status" className="font-sans text-sm text-muted-foreground">
              {signingPhase === "passkey"
                ? "Waiting for passkey… approve in your authenticator to sign the funding transfer."
                : signingPhase === "external"
                  ? "Confirm the funding transfer in your wallet…"
                  : "Preparing the funding transfer…"}
            </p>
          )}
          {action === "submitting" && (
            <p role="status" className="font-sans text-sm text-muted-foreground">
              Attaching the signed transaction to this payment…
            </p>
          )}
          {payment.status === "pending_approval" && approvable && (
            <>
              <UIButton
                title={action === "approving" ? "Checking…" : "Approve request"}
                variant="primary"
                onPress={() => void approve()}
                disabled={busy || !support?.ok}
              />
              <p className="font-sans text-xs text-muted-foreground">
                Approving freezes these exact terms. You&apos;ll then review the network fee and confirm the funding transfer with
                your{" "}
                {support?.ok && (support.mode === "external_evm" || support.mode === "external_solana") ? "wallet" : "passkey"}{" "}
                before anything is signed.
              </p>
              {support && !support.ok && (
                <p role="alert" className="font-sans text-xs text-danger">
                  {support.message}
                </p>
              )}
            </>
          )}
          {payment.status === "approved" && !busy && (
            <>
              {resumePlan && support?.ok ? (
                <UIButton
                  title="Continue to signing"
                  variant="primary"
                  onPress={() => void resume()}
                  disabled={busy}
                />
              ) : (
                <p role="status" className="font-sans text-xs text-muted-foreground">
                  {support && !support.ok
                    ? support.message
                    : "This payment is approved and waiting for its funding signature. Refresh to load the bound funding plan."}
                </p>
              )}
            </>
          )}
          {rejectable && (
            <UIButton
              title={action === "reject" ? "Rejecting…" : "Reject request"}
              onPress={() => void reject()}
              disabled={busy}
            />
          )}
          {(isTrackingStatus(payment.status) || payment.status === "approved") && (
            <UIButton title="Refresh status" onPress={() => void load()} disabled={busy} />
          )}
          {onOpenInbox && <UIButton title="All payment requests" onPress={onOpenInbox} />}
        </SectionHead>
      </Section>

      <BottomSheet
        visible={feeQuote !== null}
        title="Confirm funding transfer"
        onClose={cancelFeeReview}
        closeDisabled={signingPhase === "passkey"}
        scrimLabel="Cancel signing"
        footer={
          <div className="flex flex-col gap-2">
            <UIButton
              title="Approve & sign"
              variant="primary"
              onPress={approveFeeReview}
              disabled={!feeQuote || quoteCountdown.expired || signingPhase === "passkey"}
            />
            <UIButton title="Cancel" onPress={cancelFeeReview} />
          </div>
        }
      >
        {feeQuote && assets && planForSheet && (
          <>
            <p className="font-sans text-sm text-muted-foreground">
              Review the network and service fees for the funding transfer. Nothing is signed until you approve below.
            </p>
            <Card className="flex flex-col gap-2 px-4 py-3">
              <AmountRow label="You send (maximum debit)" value={formatAssetAmount(planForSheet.sourceAmount, assets.source)} strong />
              <AmountRow label="To deposit address (not the recipient)" value={shortAddress(planForSheet.depositAddress)} />
              <AmountRow label="Maximum provider fee" value={formatAssetAmount(planForSheet.maxFeeAmount, assets.fee)} />
            </Card>
            <FeePanel quote={feeQuote} assetSymbol={feeMeta.symbol} decimals={feeMeta.decimals} />
            <p className="font-sans text-xs text-muted-foreground">
              Confirmed with your passkey (WebAuthn). The transaction can&apos;t charge more than the authorized max fee shown above.
            </p>
          </>
        )}
      </BottomSheet>
    </div>
  );
}
