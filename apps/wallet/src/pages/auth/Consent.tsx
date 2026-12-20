// MCP client consent (apps/docs/insight.mdx). The MCP client sent
// the browser to `/oauth/authorize`, which parked a pending request and sent it
// here. Nothing is granted until this page says so — and the page shows the real
// client name, the requested scopes and which accounts are handed over.
import { useCallback, useEffect, useState } from "react";
import type { McpConsentView } from "@peridotvault/pid-types";
import { usePeridot } from "../../shared/app/AppContext";
import { UIButton } from "../../shared/components/ui/UIButton";
import { ConsentShell } from "../../feat/auth/components/ConsentShell";

/** What a scope lets the client do, in the user's words. */
const SCOPE_LABEL: Record<string, string> = {
  "wallet:read": "Read your balances and activity",
  "payments:read": "Read the payment requests it prepares",
  "payments:request": "Request payments for your review in PeridotID",
  "rebalance:write": "Read and update your rebalance plan preferences",
  "risk:write": "Read and update your risk profile",
};

/** Route-private: the request id rides the URL, never the grant itself. */
const requestId = (): string | null => new URLSearchParams(window.location.search).get("request");

export function Consent() {
  const { peridot } = usePeridot();
  const [view, setView] = useState<McpConsentView | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const id = requestId();
    if (!id) {
      setError("This link is missing its authorization request.");
      return;
    }
    void (async () => {
      const res = await peridot.agent.consentRequest(id);
      if (Array.isArray(res) || !("clientName" in res)) {
        setError("This authorization request is no longer valid.");
        return;
      }
      setView(res);
      // Payment source defaults to all of the user's EVM accounts; unselecting
      // is the narrowing action, and the grant stores exactly what was shown.
      setSelected(res.accounts.map((a) => a.id));
    })();
  }, [peridot]);

  const decide = useCallback(
    async (decision: "approve" | "deny") => {
      const id = requestId();
      if (!id) return;
      setBusy(true);
      setError(null);
      const res = await peridot.agent.consent(id, decision, decision === "approve" ? selected : undefined);
      if ("redirectTo" in res) {
        // Back to the client with the code (or `error=access_denied`).
        window.location.replace(res.redirectTo);
        return;
      }
      setBusy(false);
      setError("Could not complete the authorization. Start again from the app.");
    },
    [peridot, selected],
  );

  const toggle = (id: string) =>
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));

  return (
    <ConsentShell>
      <h1 className="self-start text-left text-xl font-semibold text-foreground">
        {view ? `Connect ${view.clientName}` : "Authorize app"}
      </h1>
      {!view && !error && <p role="status" className="text-xs text-muted-foreground">Loading the request…</p>}
      {view && (
        <>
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
                  <input
                    type="checkbox"
                    checked={selected.includes(a.id)}
                    onChange={() => toggle(a.id)}
                    disabled={busy}
                  />
                  <span className="font-sans text-xs">
                    {a.address.slice(0, 6)}…{a.address.slice(-6)} · chain {a.chainId}
                  </span>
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
    </ConsentShell>
  );
}
