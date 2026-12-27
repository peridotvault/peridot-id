// MCP client consent (apps/docs/insight.mdx). The MCP client sent
// the browser to `/oauth/authorize`, which parked a pending request and sent it
// here. Nothing is granted until this page says so — and the page shows the real
// client name, the signed-in PID, the stack environment, the requested scopes
// and which accounts are handed over.
import { useCallback, useEffect, useState } from "react";
import type { McpConsentAccount, McpConsentView } from "@peridotvault/pid-types";
import { usePeridot } from "../../shared/app/AppContext";
import { clearConsentLink, consentRequestOf } from "../../shared/app/consentResume";
import { fmtDate } from "../../shared/data/format";
import { useAccountMenu } from "../../shared/hooks/useAccountMenu";
import { useHeaderProfile } from "../../shared/hooks/useHeaderProfile";
import { UIButton } from "../../shared/components/ui/UIButton";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Check } from "../../shared/components/icons";
import { ConsentShell } from "../../feat/auth/components/ConsentShell";

/** What a scope lets the client do, in the user's words (matches MCP tools). */
const SCOPE_LABEL: Record<string, string> = {
  "wallet:read": "Read your PID, display name, linked provider names, wallet balances and Asset Classification research",
  "payments:read": "Read the payment requests and receipts it created for you",
  "payments:request": "Request payments for your review in PeridotID",
  "rebalance:write": "Update saved rebalance target tokens — never moves funds",
  "risk:write": "Update your saved risk profile level",
};

function accountLabel(account: McpConsentAccount): string {
  const short = `${account.address.slice(0, 6)}…${account.address.slice(-6)}`;
  if (account.namespace === "solana") return `${short} · Solana (${account.chainRef})`;
  const chain = account.chainId !== null ? String(account.chainId) : account.chainRef;
  return `${short} · chain ${chain}`;
}

function statusOf(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const code = (value as { statusCode?: unknown }).statusCode;
  return typeof code === "number" ? code : null;
}

function failureMessage(status: number | null): string {
  if (status === 409) {
    return "This consent screen was opened under a different account. Switch to the account it belongs to (Accounts menu, top right) and review the request again.";
  }
  if (status === 403 || status === 404) {
    return "This authorization request is no longer valid for the signed-in account. Start again from the app.";
  }
  return "Could not complete the authorization. Start again from the app.";
}

export function Consent() {
  const { peridot } = usePeridot();
  const [view, setView] = useState<McpConsentView | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const header = useHeaderProfile(view?.pid ?? "");

  const loadView = useCallback(async () => {
    const id = consentRequestOf(window.location.pathname, window.location.search);
    if (!id) {
      clearConsentLink();
      setView(null);
      setError("This link is missing or has an invalid authorization request.");
      return;
    }
    setError(null);
    try {
      const res = await peridot.agent.consentRequest(id);
      if (Array.isArray(res) || !("clientName" in res)) {
        clearConsentLink();
        setView(null);
        setError(
          statusOf(res) === 403
            ? failureMessage(403)
            : "This authorization request is no longer valid.",
        );
        return;
      }
      if (!(Date.parse(res.expiresAt) > Date.now())) {
        clearConsentLink();
        setView(null);
        setError("This authorization request has expired.");
        return;
      }
      setView(res);
      // Payment source defaults to all of the user's EVM accounts; unselecting
      // is the narrowing action, and the grant stores exactly what was shown.
      setSelected(res.accounts.map((a) => a.id));
    } catch {
      setView(null);
      setError("Could not load this authorization request. Check your connection and try again.");
    }
  }, [peridot]);

  useEffect(() => {
    void loadView();
  }, [loadView]);

  // Expiry while the page sits open: drop the pending link and require restart.
  useEffect(() => {
    if (!view) return;
    const remaining = Date.parse(view.expiresAt) - Date.now();
    if (!(remaining > 0)) {
      clearConsentLink();
      setView(null);
      setError("This authorization request has expired.");
      return;
    }
    const timer = setTimeout(() => {
      clearConsentLink();
      setView(null);
      setError("This authorization request has expired.");
    }, Math.min(remaining, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [view]);

  const decide = useCallback(
    async (decision: "approve" | "deny") => {
      const id = consentRequestOf(window.location.pathname, window.location.search);
      if (!id) return;
      setBusy(true);
      setError(null);
      try {
        const res = await peridot.agent.consent(id, decision, decision === "approve" ? selected : undefined);
        if ("redirectTo" in res) {
          clearConsentLink();
          // Back to the client with the code (or `error=access_denied`).
          window.location.replace(res.redirectTo);
          return;
        }
        // Owner switch / expired / consumed / owner-binding conflict: never
        // retry under the switched account; require a fresh view.
        clearConsentLink();
        setView(null);
        setError(failureMessage(statusOf(res)));
        setBusy(false);
      } catch {
        setBusy(false);
        setError("Could not complete the authorization. Check your connection and start again from the app.");
      }
    },
    [peridot, selected],
  );

  // Switching identity from the topbar reloads the request under the newly
  // active PID so a 409 (opened under another account) is recoverable in place.
  const accountMenu = useAccountMenu(() => void loadView(), undefined, true);

  const toggle = (id: string) =>
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));

  const hasRequest = consentRequestOf(window.location.pathname, window.location.search) !== null;

  return (
    <ConsentShell
      pid={view?.pid ?? null}
      sessionLabel={header.displayName}
      avatarUrl={header.avatarUrl}
      level={header.level}
      accountMenu={accountMenu}
    >
      <h1 className="self-start text-left text-xl font-semibold text-foreground">
        {view ? `Connect ${view.clientName}` : "Authorize app"}
      </h1>
      {!view && !error && <p role="status" className="text-xs text-muted-foreground">Loading the request…</p>}
      {view && (
        <>
          <div className="flex flex-col gap-1 rounded-md border border-border bg-card/60 p-3 text-xs text-muted-foreground">
            <span>
              Signed in as <span className="font-medium text-foreground">{view.pid}</span>
            </span>
            <span>
              Environment:{" "}
              <span className="font-medium text-foreground">
                {view.environment === "testnet" ? "Testnet (test money)" : "Mainnet (real money)"}
              </span>
            </span>
            <span>
              Client: <span className="font-medium text-foreground">{view.clientName}</span>
            </span>
            <span className="break-all">
              Client ID: <span className="select-all font-medium text-foreground">{view.clientId}</span>
            </span>
            <span className="break-all">
              Redirect URI: <span className="select-all font-medium text-foreground">{view.redirectUri}</span>
            </span>
            <span className="break-all">
              Resource: <span className="select-all font-medium text-foreground">{view.resource}</span>
            </span>
            <span>
              Request expires: <span className="font-medium text-foreground">{fmtDate(view.expiresAt)}</span>
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            <span className="text-foreground">{view.clientName}</span> wants to use your PeridotID identity over MCP.
            It never gets your keys and cannot sign for you.
          </p>
          <ul className="flex flex-col gap-1 text-sm text-foreground">
            {view.scopes.map((scope) => (
              <li key={scope}>· {SCOPE_LABEL[scope] ?? scope}</li>
            ))}
          </ul>
          {view.accounts.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                Accounts it may use for payments
              </span>
              {view.accounts.map((a) => (
                <label key={a.id} className="flex items-center gap-2 text-sm text-foreground">
                  <Checkbox
                    checked={selected.includes(a.id)}
                    onCheckedChange={() => toggle(a.id)}
                    disabled={busy}
                    aria-label={`Account ${accountLabel(a)}`}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-border bg-elevated data-checked:border-accent data-checked:bg-accent"
                  >
                    <CheckboxIndicator aria-hidden="true" className="flex items-center justify-center text-accent-foreground">
                      <Check size={12} aria-hidden="true" />
                    </CheckboxIndicator>
                  </Checkbox>
                  <span className="font-sans text-xs">{accountLabel(a)}</span>
                </label>
              ))}
            </div>
          )}
          <UIButton
            title={busy ? "Working…" : "Allow"}
            onPress={() => void decide("approve")}
            disabled={busy}
          />
          <UIButton title="Deny" variant="outline" onPress={() => void decide("deny")} disabled={busy} />
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {!view && error && hasRequest && (
        <UIButton title="Review again" variant="outline" onPress={() => void loadView()} />
      )}
    </ConsentShell>
  );
}
