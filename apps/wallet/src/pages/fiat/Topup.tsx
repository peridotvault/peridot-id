import { useEffect, useState } from "react";
import { Section } from "../../shared/components/ui/Section";
import { TextField } from "../../shared/components/ui/TextField";
import { openExternalUrl } from "../../shared/app/openExternal";
import { usePeridot } from "../../shared/app/AppContext";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { UIButton } from "../../shared/components/ui/UIButton";
import { Label } from "../../shared/components/ui/Label";
import { fmtIdr } from "../../shared/data/fiat";
import { isNetworkSwitching, isTestnetMode } from "../../shared/data/networkMode";
import { useNetworkMode } from "../../shared/hooks/useNetworkMode";
import { FiatQuoteBreakdown } from "../../feat/fiat/components/FiatQuoteBreakdown";
import { digitsOnly, groupDigits } from "../../feat/fiat/utils/topupAmount";
import { useDepositQuote } from "../../feat/fiat/hooks/useDepositQuote";
import { useCheckoutSync } from "../../feat/fiat/hooks/useCheckoutSync";
import { play } from "../../shared/sfx/player";
import { mutateFiat } from "../../shared/data/fiatCache";

/**
 * Top up the internal fiat ledger via DOKU Checkout. Enter the NET amount you
 * want credited; the PeridotID checkout summary shows Amount, the combined
 * Transfer Fee (PeridotID fee + PPN, DOKU gateway fee + PPN), any app fee, and
 * the Total Payment — so you know the final amount before DOKU. Pay opens the
 * DOKU-hosted page (all banks, QRIS, e-money, cards). After paying, tap Check
 * payment status (auto-checked once on return) — your balance updates with the
 * exact quoted net once the payment is confirmed.
 */
export function Topup({ onDone }: { onDone: () => void }) {
  const { peridot } = usePeridot();
  const [net, setNet] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ANT-341 FR1: move focus to the error on failed submit (SR + keyboard).
  useEffect(() => {
    if (error) document.getElementById("topup-error")?.focus?.();
  }, [error]);
  const q = useDepositQuote(peridot, net, setError);
  const sync = useCheckoutSync(peridot);
  // DOKU checkout moves real money — mainnet-only, and paused mid-transition
  // (ANT-15 req 4). Testnet users top up with devnet SOL, not rupiah.
  const nm = useNetworkMode();
  const gated = nm.testnet;
  const frozen = nm.switching;

  const digits = net.replace(/\D/g, "");
  const belowMin = /^\d+$/.test(digits) && BigInt(digits) > 0n && BigInt(digits) < q.minimum;

  const openUrl = (url: string) => {
    openExternalUrl(url).catch(() => setError("Could not open the payment page."));
  };

  const createCheckout = async () => {
    setBusy(true);
    setError(null);
    sync.setPending(null);
    try {
      if (isTestnetMode()) {
        setError("Top-ups are disabled in Testnet Mode — real-money checkout is mainnet-only.");
        return;
      }
      if (isNetworkSwitching()) {
        setError("Network is switching — wait a moment, then try again.");
        return;
      }
      if (!/^\d+$/.test(digits) || BigInt(digits) <= 0n) {
        setError("Enter the net amount you want credited.");
        return;
      }
      if (BigInt(digits) < q.minimum) {
        setError(`Minimum top-up is ${fmtIdr(q.minimum.toString())}.`);
        return;
      }
      const method = q.method;
      if (!method) {
        setError("No payment methods available right now.");
        return;
      }
      const deposit = await mutateFiat(() => peridot.fiat.checkoutDeposit(digits, undefined, method));
      sync.setPending(deposit);
      setNet("");
      q.setQuote(null);
      play("checkout-opened");
      // Take the user straight to payment — the manual button below remains
      // as fallback when deep-linking is blocked.
      openUrl(deposit.paymentUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      play("failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <div className="pt-0 flex flex-col gap-4 px-6 py-6">
          <PushHeader
            onBack={onDone}
            title="Top Up"
          />
          {gated && (
            <div className="-mx-6 flex flex-col border-t border-border bg-secondary px-6 py-3">
              <span className="font-sans text-sm font-semibold text-foreground">Disabled in Testnet Mode</span>
              <span className="font-sans text-sm leading-5 text-muted-foreground">
                Real-money checkout is mainnet-only — switch back to Mainnet in Settings to top up.
              </span>
            </div>
          )}
          {frozen && !gated && <p className="text-xs text-muted-foreground">Network is switching — top-ups pause until balances reload.</p>}

          {/* ANT-341 FR7: submit errors render above the fold (no scroll to find them). */}
          {error && <p role="alert" tabIndex={-1} id="topup-error" className="text-sm text-danger">{error}</p>}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="topupAmount">Amount credited to you (IDR)</Label>
            <TextField id="topupAmount" aria-label="Amount credited to you (IDR)" className="[--placeholder:var(--color-muted-foreground)]" value={groupDigits(net)} onChangeText={(t) => setNet(digitsOnly(t))} keyboardType="numeric" placeholder="10.000"  />
            {belowMin && <p role="alert" className="text-sm text-danger">Minimum top-up is {fmtIdr(q.minimum.toString())}.</p>}

            {q.quote && (
              <>
                {q.noMethods ? (
                  <p role="alert" className="text-sm text-danger">No payment methods available right now. Try again later.</p>
                ) : (
                  <FiatQuoteBreakdown
                    quote={q.quote}
                    transferFee={q.transferFee}
                    selectedTotalIdr={q.selected?.totalIdr ?? q.quote.totalIdr}
                    method={q.method}
                    editable
                    onMethod={q.setMethod}
                  />
                )}
              </>
            )}

            <UIButton
              title={busy ? "Creating…" : q.selected ? `Pay ${fmtIdr(q.selected.totalIdr)}` : "Pay"}
              onPress={createCheckout}
              disabled={busy || gated || frozen || !q.quote || belowMin || q.noMethods}
              variant="primary"
            />
            {sync.pending && (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs text-muted-foreground">Complete your payment, then tap Check status — your balance updates once the payment is confirmed.</p>
                <UIButton
                  title={sync.syncing ? "Checking…" : "Check payment status"}
                  onPress={() => sync.checkStatus(sync.pending!)}
                  disabled={sync.syncing}
                />
                <UIButton title="Open payment page" onPress={() => openUrl(sync.pending!.paymentUrl)} />
              </div>
            )}
            {sync.syncMsg && <p role="status" className="text-xs text-muted-foreground">{sync.syncMsg}</p>}
          </div>

          <p className="text-xs text-muted-foreground">
            Minimum top-up {fmtIdr(q.minimum.toString())} net. Verified apps pay a 0 IDR PeridotID fee. Tap Check payment status after paying — your balance updates once confirmed.
          </p>
        </div>
      </Section>
    </div>
  );
}
