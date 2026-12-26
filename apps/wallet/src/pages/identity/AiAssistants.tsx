import { useCallback, useEffect, useState } from "react";
import { confirm } from "@ui-sdk/react/alert-dialog";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import type { McpConnectionView } from "@peridotvault/pid-types";
import { Bot, Check, Copy, Link2, Terminal, X } from "../../shared/components/icons";
import { usePeridot } from "../../shared/app/AppContext";
import { BOOT_NETWORK_MODE } from "../../shared/app/config";
import {
  ASSISTANT_CONNECT_COPY,
  ASSISTANT_CONNECT_URLS,
  ASSISTANT_GUIDES,
  ASSISTANT_GUIDE_ORDER,
  CONNECT_FALLBACK_HINT,
  LOCAL_MCP_URL_HINT,
  MCP_APPROVAL_STEPS,
  MCP_SAFETY_NOTE,
  copyText,
  defaultMcpResourceUrl,
  guideCommandText,
  needsPublicMcpUrlHint,
  resolveMcpResourceUrl,
  type AssistantKey,
  type GuideKey,
} from "../../shared/app/agentConnect";
import { openExternalUrl } from "../../shared/app/openExternal";
import { fmtDay } from "../../shared/data/format";
import { play } from "../../shared/sfx/player";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Card } from "../../shared/components/ui/Card";
import { AsciiRidges } from "../../shared/components/ui/AsciiRidges";
import { ClaudeMark, OpenAiMark } from "../../shared/components/ui/AiMarks";
import { IconButton } from "../../shared/components/ui/IconButton";
import { UIButton } from "../../shared/components/ui/UIButton";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Retry } from "../../shared/components/ui/Retry";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { SkeletonBlock } from "../../shared/components/ui/Skeleton";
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

// Mount storyboard (ms from mount):
//   0  header + intro       step-in
//  80  connect hero card    agents-enter
// 140  connected rows       agents-enter, +60ms per row
const TIMING = { hero: 80, connected: 140, rowStagger: 60 } as const;

const GUIDE_ITEM_CLASS =
  "min-h-10 whitespace-nowrap rounded-md px-3 font-sans text-sm font-medium text-muted-foreground hover:bg-hover data-checked:bg-elevated data-checked:text-foreground";

function GuideMark({ guide, className }: { guide: GuideKey; className?: string }) {
  if (guide === "chatgpt") return <OpenAiMark className={className} />;
  if (guide === "claude" || guide === "claude-code") return <ClaudeMark className={className} />;
  return <Terminal className={className} aria-hidden />;
}

function CommandBlock({
  label,
  command,
  disabled,
}: {
  label: string;
  command: string;
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const res = await copyText(command);
    if (res.ok) {
      setCopied(true);
      play("copied");
      toast.success("Command copied", { duration: 2000 });
    } else {
      toast.error(res.error);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-sans text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5 rounded-md border border-border bg-background/70 p-1 pl-3">
        <code className="min-w-0 flex-1 select-all break-all font-sans text-xs leading-5 text-foreground">
          {command}
        </code>
        <IconButton
          label={copied ? "Command copied" : `Copy command: ${label}`}
          icon={copied ? <Check size={16} className="text-success" /> : <Copy size={16} />}
          onPress={() => void copy()}
          disabled={disabled}
          variant="ghost"
          sfx="action"
        />
      </div>
    </div>
  );
}

function AssistantMark({ name, className }: { name?: string | null; className?: string }) {
  const key = (name ?? "").toLowerCase();
  if (key.includes("claude") || key.includes("anthropic")) return <ClaudeMark className={className} />;
  if (key.includes("chatgpt") || key.includes("openai")) return <OpenAiMark className={className} />;
  return <Bot className={className} aria-hidden />;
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
  const [guide, setGuide] = useState<GuideKey>("chatgpt");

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
        <SectionHead className="pb-4 pt-0">
          <PushHeader onBack={onDone} title="AI assistants" />
          <p className="step-in mt-1 max-w-md font-sans text-sm leading-5 text-muted-foreground">
            Connect an AI assistant through MCP. Each connection gets its own session, scoped permissions and expiry — review or revoke it here.
          </p>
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
        <SectionTitle>Connect an assistant</SectionTitle>
        <SectionHead className="pt-0">
          <Card
            className="agents-hero agents-enter relative isolate overflow-hidden p-4"
            style={{ animationDelay: `${TIMING.hero}ms` }}
          >
            <AsciiRidges
              color="#87ee83"
              exposure={0.5}
              gain={2.5}
              elementSize={12}
              opacity={0.9}
              layers={6}
              detail={3}
              hasCursorInteraction={false}
              containerOpacity={0.3}
              veil={false}
            />
            <div className="relative z-10">
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-accent/30 bg-accent/10 text-accent">
                <Link2 size={20} aria-hidden />
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-sans text-sm font-semibold text-foreground">Model Context Protocol</p>
                <p className="mt-0.5 font-sans text-xs leading-5 text-muted-foreground">
                  Bring your AI into your PeridotID with one secure, revocable connection.
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-1.5">
              <span className="font-sans text-xs font-medium text-muted-foreground">MCP server URL</span>
              <div className="flex items-center gap-1.5 rounded-md border border-border bg-background/70 p-1 pl-3">
                <code className="min-w-0 flex-1 select-all break-all font-sans text-xs leading-5 text-foreground">
                  {urlResolving ? "Resolving MCP server URL…" : mcpUrl}
                </code>
                <IconButton
                  label={copyStatus === "copied" ? "MCP server URL copied" : "Copy MCP server URL"}
                  icon={copyStatus === "copied" ? <Check size={16} className="text-success" /> : <Copy size={16} />}
                  onPress={() => void copyUrl()}
                  disabled={actionsDisabled}
                  variant="ghost"
                  sfx="action"
                />
              </div>
            </div>

            {copyStatus === "error" && (
              <p role="alert" className="mt-3 font-sans text-xs leading-5 text-danger">
                Couldn't copy automatically. Select the URL above and copy it manually.
              </p>
            )}

            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <UIButton
                title={connecting === "chatgpt" ? "Opening ChatGPT…" : "Connect ChatGPT"}
                icon={<OpenAiMark className="h-4 w-4" />}
                variant="primary"
                disabled={actionsDisabled}
                onPress={() => void connect("chatgpt")}
              />
              <UIButton
                title={connecting === "claude" ? "Opening Claude…" : "Connect Claude"}
                icon={<ClaudeMark className="h-4 w-4" />}
                variant="outline"
                disabled={actionsDisabled}
                onPress={() => void connect("claude")}
              />
            </div>
            <p className="mt-3 font-sans text-xs leading-5 text-muted-foreground">{CONNECT_FALLBACK_HINT}</p>
            </div>
          </Card>
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>Setup guides</SectionTitle>
        <SectionHead className="pt-0">
          <div className="overflow-x-auto pb-1">
            <SegmentedControl
              value={guide}
              onValueChange={(value) => {
                if (value) setGuide(value as GuideKey);
              }}
              aria-label="Choose an AI assistant"
              className="w-max gap-1"
            >
              {ASSISTANT_GUIDE_ORDER.map((key) => (
                <SegmentedControlItem key={key} value={key} className={GUIDE_ITEM_CLASS}>
                  {ASSISTANT_GUIDES[key].label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
          {(() => {
            const g = ASSISTANT_GUIDES[guide];
            return (
              <Card key={guide} className="step-in mt-3 p-4">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-elevated text-foreground">
                    <GuideMark guide={guide} className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-sans text-sm font-semibold text-foreground">{g.name}</p>
                    <p className="mt-0.5 font-sans text-xs leading-5 text-muted-foreground">{g.intro}</p>
                  </div>
                </div>
                <ol className="mt-4 flex flex-col gap-2.5">
                  {g.steps.map((step, i) => (
                    <li key={step} className="flex items-start gap-2.5">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border bg-elevated font-sans text-xs font-medium tabular-nums text-muted-foreground">
                        {i + 1}
                      </span>
                      <span className="font-sans text-sm leading-5 text-muted-foreground">{step}</span>
                    </li>
                  ))}
                </ol>
                {g.commands && g.commands.length > 0 && (
                  <div className="mt-4 flex flex-col gap-3">
                    {g.commands.map((cmd) => (
                      <CommandBlock
                        key={cmd.label}
                        label={cmd.label}
                        command={guideCommandText(cmd.template, mcpUrl)}
                        disabled={actionsDisabled}
                      />
                    ))}
                  </div>
                )}
                {g.cloud && needsPublicMcpUrlHint(mcpUrl) && (
                  <p
                    role="note"
                    className="mt-3 rounded-md border border-risk-moderate/40 bg-risk-moderate/10 px-3 py-2 font-sans text-xs leading-5 text-risk-moderate"
                  >
                    {LOCAL_MCP_URL_HINT}
                  </p>
                )}
              </Card>
            );
          })()}
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>How approval works</SectionTitle>
        <SectionHead className="pt-0">
          <Card className="flex flex-col gap-3 p-4">
            <ol className="flex flex-col gap-2.5">
              {MCP_APPROVAL_STEPS.map((step, i) => (
                <li key={step} className="flex items-start gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border bg-elevated font-sans text-xs font-medium tabular-nums text-muted-foreground">
                    {i + 1}
                  </span>
                  <span className="font-sans text-sm leading-5 text-muted-foreground">{step}</span>
                </li>
              ))}
            </ol>
            <p className="font-sans text-xs leading-5 text-muted-foreground">{MCP_SAFETY_NOTE}</p>
          </Card>
        </SectionHead>
      </Section>

      {!mainnetOnly && (
        <Section>
          <SectionTitle>
            <span className="flex items-center justify-between gap-2">
              <span>Connected</span>
              {!loading && (
                <span className="rounded-md border border-border bg-elevated px-2 py-0.5 font-sans text-xs font-medium tabular-nums text-muted-foreground">
                  {mcps.length}
                </span>
              )}
            </span>
          </SectionTitle>
          {loading ? (
            <div role="status" aria-label="Loading connected assistants" className="flex flex-col gap-2 px-6 pb-5">
              <span className="sr-only">Loading connected assistants…</span>
              {[0, 1].map((i) => (
                <Card key={i} className="flex items-center gap-3 p-4">
                  <SkeletonBlock className="h-10 w-10 shrink-0" />
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <SkeletonBlock className="h-4 w-1/3" />
                    <SkeletonBlock className="h-3 w-1/2" />
                  </div>
                </Card>
              ))}
            </div>
          ) : mcps.length === 0 && !error ? (
            <div className="px-6 pb-5">
              <Card
                className="agents-enter flex flex-col items-center gap-3 px-4 py-8 text-center"
                style={{ animationDelay: `${TIMING.connected}ms` }}
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-border bg-elevated text-muted-foreground">
                  <Bot size={22} aria-hidden />
                </div>
                <div className="flex max-w-xs flex-col gap-1">
                  <span className="font-sans text-sm font-semibold text-foreground">No connected assistants</span>
                  <span className="font-sans text-xs leading-5 text-muted-foreground">
                    Connect ChatGPT or Claude above, or add the MCP server URL in another client.
                  </span>
                </div>
              </Card>
            </div>
          ) : mcps.length > 0 ? (
            <div className="flex flex-col gap-2 px-6 pb-5">
              {mcps.map((m, i) => (
                <Card
                  key={m.id}
                  className="agents-enter p-4"
                  style={{ animationDelay: `${TIMING.connected + i * TIMING.rowStagger}ms` }}
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-elevated text-foreground">
                      <AssistantMark name={m.clientName} className="h-5 w-5" />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="truncate font-sans text-base font-semibold text-foreground">
                          {m.clientName}
                        </span>
                        <span className="flex shrink-0 items-center gap-1 rounded-md border border-success/30 bg-success/10 px-1.5 py-0.5 font-sans text-xs text-success">
                          <Check size={12} aria-hidden />
                          Connected
                        </span>
                      </div>
                      <span className="font-sans text-xs leading-5 text-muted-foreground">
                        {m.accountIds.length} {m.accountIds.length === 1 ? "account" : "accounts"} ·{" "}
                        {lastUsedLabel(m.lastUsedAt)}
                      </span>
                      {m.scopes.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {m.scopes.map((scope) => (
                            <span
                              key={scope}
                              className="rounded-md border border-border bg-elevated px-2 py-0.5 font-sans text-xs text-muted-foreground"
                            >
                              {scope}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <Pressable
                      onPress={() => void disconnect(m.id, m.clientName)}
                      disabled={busy}
                      accessibilityLabel={`Disconnect ${m.clientName}`}
                      className="shrink-0"
                    >
                      <span className="flex h-10 items-center gap-1.5 rounded-md px-3 font-sans text-sm font-medium text-danger transition-colors hover:bg-danger/10">
                        <X size={14} aria-hidden />
                        Disconnect
                      </span>
                    </Pressable>
                  </div>
                </Card>
              ))}
            </div>
          ) : null}
        </Section>
      )}
    </div>
  );
}
