import { useCallback, useEffect, useState } from "react";
import { confirm } from "@ui-sdk/react/alert-dialog";
import type { McpConnectionView } from "@peridotvault/pid-types";
import { Bot } from "../../shared/components/icons";
import { usePeridot } from "../../shared/app/AppContext";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { ListRow, RowTile } from "../../shared/components/ui/ListRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Section, SectionHead } from "../../shared/components/ui/Section";

/**
 * AI assistants (MCP). The list of clients authorized to read this identity;
 * connections start in the client's own connector settings.
 */
export function AiAssistants({ onDone }: { onDone: () => void }) {
  const { peridot } = usePeridot();
  const [mcps, setMcps] = useState<McpConnectionView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await peridot.agent.connections();
    setMcps(Array.isArray(res) ? (res as McpConnectionView[]) : []);
  }, [peridot]);

  useEffect(() => {
    load().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [load]);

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
      await peridot.agent.revokeConnection(id);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pb-0 pt-0">
          <PushHeader onBack={onDone} title="AI assistants" />
        </SectionHead>
      </Section>

      {error && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            <p role="alert" className="font-sans text-sm text-foreground">
              {error}
            </p>
          </SectionHead>
        </Section>
      )}

      <Section>
        <div className="flex flex-col">
          {mcps.map((m) => (
            <ListRow key={m.id}>
              <RowTile>
                <Bot size={16} className="text-foreground" />
              </RowTile>
              <span className="flex-1 font-sans text-base font-semibold text-foreground">{m.clientName}</span>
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
        {mcps.length === 0 && (
          <p className="px-6 pb-4 text-xs text-muted-foreground">
            None connected. Connect one from ChatGPT, Claude or another MCP client.
          </p>
        )}
      </Section>
    </div>
  );
}
