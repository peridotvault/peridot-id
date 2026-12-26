import { useCallback, useEffect, useState } from "react";
import { confirm } from "@ui-sdk/react/alert-dialog";
import type { McpConnectionView } from "@peridotvault/pid-types";
import { ArrowUpRight, Bot, Check, Copy } from "../../shared/components/icons";
import { usePeridot } from "../../shared/app/AppContext";
import { BOOT_NETWORK_MODE } from "../../shared/app/config";
import {
  ASSISTANT_CONNECT_COPY,
  ASSISTANT_CONNECT_URLS,
  CONNECT_FALLBACK_HINT,
  LOCAL_MCP_URL_HINT,
  copyText,
  defaultMcpResourceUrl,
  needsPublicMcpUrlHint,
  resolveMcpResourceUrl,
  type AssistantKey,
} from "../../shared/app/agentConnect";
import { openExternalUrl } from "../../shared/app/openExternal";
import { fmtDay } from "../../shared/data/format";
import { play } from "../../shared/sfx/player";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Card } from "../../shared/components/ui/Card";
import { UIButton } from "../../shared/components/ui/UIButton";
import { ListRow, RowTile } from "../../shared/components/ui/ListRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Retry } from "../../shared/components/ui/Retry";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { toast } from "../../shared/components/ui/Toast";

/** SDK ApiError bodies are plain objects carrying `statusCode`. */
function apiErrorOf(value: unknown): { statusCode: number; message: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as { statusCode?: unknown; message?: unknown };
  if (typeof v.statusCode !== "number") return null;
  const raw = v.message;
  const text = Array.isArray(raw) ? raw.join(" ") : typeof raw === "string" ? raw : "";
  return { statusCode: v.statusCode, message: text || `Request failed (${v.statusCode})` };
}

function errorText(e: unknown): string {
  const api = apiErrorOf(e);
  if (api) return api.message;
  return e instanceof Error && e.message ? e.message : String(e);
}

function lastUsedLabel(lastUsedAt: string | null): string {
  if (!lastUsedAt) return "Not used yet";
  const at = Date.parse(lastUsedAt);
  return Number.isFinite(at) ? `Last used ${fmtDay(at)}` : "Not used yet";
}

/**
 * AI assistants (MCP). The list of clients authorized to read this identity;
 * the connect shortcut copies the MCP server URL and opens the client's
 * connector settings, where the user adds it and approves consent here.
 *
 * MCP and its OAuth grant endpoints are mainnet-only: on a testnet boot the
 * screen shows a notice instead of fetching grants (the testnet API answers
 * 404 by design). The MCP URL always resolves from the mainnet API origin.
 */
export function AiAssistants({ onDone }: { onDone: () => void }) {
  const { peridot } = usePeridot();
  const mainnetOnly = BOOT_NETWORK_MODE === "testnet";
  const [mcps, setMcps] = useState<McpConnectionView[]>([]);
  const [loading, setLoading] = useState(!mainnetOnly);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mcpUrl, setMcpUrl] = useState(() => defaultMcpResourceUrl());
  const [urlResolving, setUrlResolving] = useState(true);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "error">("idle");
  const [connecting, setConnecting] = useState<AssistantKey | null>(null);

  const load = useCallback(async () => {
    if (mainnetOnly) return;
    setLoading(true);
    setError(null);
    try {
      const res = await peridot.agent.connections();
      const apiError = apiErrorOf(res);
      if (apiError) {
        setError(`Couldn't load connected assistants: ${apiError.message}`);
        return;
      }
      if (!Array.isArray(res)) {
        setError("Couldn't load connected assistants: unexpected response.");
        return;
      }
      setMcps(res as McpConnectionView[]);
    } catch (e) {
      setError(`Couldn't load connected assistants: ${errorText(e)}`);
    } finally {
      setLoading(false);
    }
  }, [peridot, mainnetOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let alive = true;
    resolveMcpResourceUrl()
      .then((url) => {
        if (alive) setMcpUrl(url);
      })
      .finally(() => {
        if (alive) setUrlResolving(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const copyUrl = useCallback(async () => {
    const res = await copyText(mcpUrl);
    if (res.ok) {
      setCopyStatus("copied");
      play("copied");
      toast.success("MCP server URL copied", { duration: 2000 });
    } else {
      setCopyStatus("error");
      toast.error(res.error);
    }
    return res.ok;
  }, [mcpUrl]);

  // Copy first, open in the same gesture (both browser APIs want user
  // activation); feedback lands once the clipboard result settles.
  const connect = useCallback(
    async (assistant: AssistantKey) => {
      setConnecting(assistant);
      const copyPromise = copyText(mcpUrl);
      let openFailed = false;
      try {
        await openExternalUrl(ASSISTANT_CONNECT_URLS[assistant]);
      } catch {
        openFailed = true;
      }
      const copy = await copyPromise;
      if (copy.ok) {
        setCopyStatus("copied");
        play("copied");
        toast.success("MCP server URL copied", { duration: 2000 });
      } else {
        setCopyStatus("error");
        toast.error(copy.error);
      }
      if (openFailed) {
        toast.error(`Couldn't open ${ASSISTANT_CONNECT_COPY[assistant].name} settings.`);
      }
      setConnecting(null);
    },
    [mcpUrl],
  );

  const disconnect = async (id: string, label: string) => {
    if (
      !(await confirm({
        title: `Disconnect ${label}?`,
        description: "It stops signing in here; reconnect it from the client any time.",
        confirmLabel: "Disconnect",
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const res = await peridot.agent.revokeConnection(id);
      if (res !== true) {
        setError(`Couldn't disconnect ${label}: ${apiErrorOf(res)?.message ?? "request failed"}.`);
        return;
      }
      await load();
    } catch (e) {
      setError(`Couldn't disconnect ${label}: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const urlReady = !urlResolving;
  const actionsDisabled = busy || connecting !== null || !urlReady;

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pb-0 pt-0">
          <PushHeader onBack={onDone} title="AI assistants" />
        </SectionHead>
      </Section>

      {mainnetOnly && (
        <Section className="border-t-risk-moderate/40 bg-risk-moderate/10">
          <SectionHead className="py-3">
            <p role="note" className="font-sans text-sm leading-5 text-foreground">
              AI assistants and MCP are mainnet-only. The MCP server URL below points at Mainnet; switch to
              Mainnet in Settings to view or disconnect connected assistants.
            </p>
          </SectionHead>
        </Section>
      )}

      {error && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            <p role="alert" className="font-sans text-sm text-foreground">
              {error}
            </p>
            {!mainnetOnly && <Retry onPress={() => void load()} label="Retry loading connected assistants" />}
          </SectionHead>
        </Section>
      )}

      <Section>
        <SectionTitle>Connect ChatGPT</SectionTitle>
        <SectionHead className="pt-0">
          <Card className="flex flex-col gap-4 p-4">
            <ol className="flex list-decimal flex-col gap-1.5 pl-4 font-sans text-sm leading-5 text-muted-foreground">
              {ASSISTANT_CONNECT_COPY.chatgpt.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <div className="flex flex-col gap-1.5">
              <span className="font-sans text-xs font-medium text-muted-foreground">MCP server URL</span>
              <code className="select-all break-all rounded-md border border-border bg-elevated px-3 py-2 font-sans text-xs text-foreground">
                {mcpUrl}
              </code>
            </div>
            {needsPublicMcpUrlHint(mcpUrl) && (
              <p
                role="note"
                className="rounded-md border border-risk-moderate/40 bg-risk-moderate/10 px-3 py-2 font-sans text-xs leading-5 text-risk-moderate"
              >
                {LOCAL_MCP_URL_HINT}
              </p>
            )}
            {copyStatus === "error" && (
              <p role="alert" className="font-sans text-xs leading-5 text-danger">
                Couldn't copy automatically. Select the URL above and copy it manually.
              </p>
            )}
            <div className="flex flex-col gap-2">
              <UIButton
                title="Connect ChatGPT"
                icon={<ArrowUpRight size={16} />}
                variant="primary"
                disabled={actionsDisabled}
                onPress={() => void connect("chatgpt")}
              />
              <UIButton
                title="Connect Claude"
                icon={<ArrowUpRight size={16} />}
                variant="outline"
                disabled={actionsDisabled}
                onPress={() => void connect("claude")}
              />
              <UIButton
                title={
                  urlResolving
                    ? "Resolving MCP server URL…"
                    : copyStatus === "copied"
                      ? "MCP server URL copied"
                      : "Copy MCP server URL"
                }
                icon={copyStatus === "copied" ? <Check size={16} /> : <Copy size={16} />}
                variant="outline"
                disabled={actionsDisabled}
                onPress={() => void copyUrl()}
              />
            </div>
            <p className="font-sans text-xs leading-5 text-muted-foreground">{CONNECT_FALLBACK_HINT}</p>
          </Card>
        </SectionHead>
      </Section>

      {!mainnetOnly && (
        <Section>
          <SectionTitle>Connected</SectionTitle>
          {loading ? (
            <p role="status" className="px-6 pb-4 font-sans text-xs text-muted-foreground">
              Loading connected assistants…
            </p>
          ) : (
            <>
              <div className="flex flex-col">
                {mcps.map((m) => (
                  <ListRow key={m.id}>
                    <RowTile>
                      <Bot size={16} className="text-foreground" />
                    </RowTile>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate font-sans text-base font-semibold text-foreground">
                        {m.clientName}
                      </span>
                      {m.scopes.length > 0 && (
                        <span className="break-words font-sans text-xs leading-5 text-muted-foreground">
                          {m.scopes.join(", ")}
                        </span>
                      )}
                      <span className="font-sans text-xs leading-5 text-muted-foreground">
                        {m.accountIds.length} {m.accountIds.length === 1 ? "account" : "accounts"} ·{" "}
                        {lastUsedLabel(m.lastUsedAt)}
                      </span>
                    </div>
                    <Pressable
                      onPress={() => void disconnect(m.id, m.clientName)}
                      disabled={busy}
                      accessibilityLabel={`Disconnect ${m.clientName}`}
                    >
                      <span className="p-2 font-sans text-sm text-danger">Disconnect</span>
                    </Pressable>
                  </ListRow>
                ))}
              </div>
              {!error && mcps.length === 0 && (
                <p className="px-6 pb-4 text-xs text-muted-foreground">
                  None connected. Use Connect ChatGPT above, or add the URL in Claude or another MCP client.
                </p>
              )}
            </>
          )}
        </Section>
      )}
    </div>
  );
}
