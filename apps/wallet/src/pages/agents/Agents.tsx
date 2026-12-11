import { useCallback, useEffect, useState } from "react";
import { confirm } from "@ui-sdk/react/alert-dialog";
import type { McpConnectionView } from "@peridotvault/pid-types";
import { Bot, Link2 } from "../../shared/components/icons";
import { usePeridot } from "../../shared/app/AppContext";
import { useAgentLinks } from "../../feat/identity/hooks/useAgentLinks";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { Label } from "../../shared/components/ui/Label";
import { ListRow, RowTile } from "../../shared/components/ui/ListRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { TextField } from "../../shared/components/ui/TextField";
import { UIButton } from "../../shared/components/ui/UIButton";

/** Status copy for an Agent ID attachment. "resolved" never appears: nothing resolves names. */
const AGENT_STATUS: Record<string, string> = {
  proof_verified: "Verified",
  active: "Verified · published on chain",
  revoked: "Revoked",
};

/**
 * Agents tab. One entry point — Connect Agent — and the list of what is already
 * attached. Binance Agent ID is the only provider for now; the picker comes when
 * a second one exists.
 */
export function Agents() {
  const { peridot } = usePeridot();
  const agent = useAgentLinks();
  const [connectOpen, setConnectOpen] = useState(false);
  const [name, setName] = useState("");
  const [holder, setHolder] = useState("");
  const [signature, setSignature] = useState("");
  const [txHash, setTxHash] = useState("");

  const [mcps, setMcps] = useState<McpConnectionView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMcp = useCallback(async () => {
    const res = await peridot.agent.connections();
    setMcps(Array.isArray(res) ? (res as McpConnectionView[]) : []);
  }, [peridot]);

  useEffect(() => {
    loadMcp().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [loadMcp]);

  const close = () => {
    setConnectOpen(false);
    setSignature("");
    setTxHash("");
    agent.reset();
  };

  const disconnect = async (id: string, label: string) => {
    if (
      !(await confirm({
        title: `Disconnect ${label}?`,
        description: "It stops signing in here; reconnect it from this screen any time.",
        confirmLabel: "Disconnect",
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await peridot.agent.revokeConnection(id);
      await loadMcp();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pb-4">
          <h1 className="text-xl font-semibold text-foreground">Agents</h1>
        </SectionHead>
        <div className="px-6 pb-5">
          <UIButton title="Connect Agent" onPress={() => setConnectOpen(true)} variant="primary" />
        </div>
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
        <SectionHead className="py-3">
          <Label>Binance Agent ID</Label>
        </SectionHead>
        <div className="flex flex-col">
          {agent.links.map((l) => (
            <ListRow key={l.id}>
              <RowTile>
                <Link2 size={16} className="text-foreground" />
              </RowTile>
              <div className="flex flex-1 flex-col gap-0.5">
                <span className="font-sans text-base font-semibold text-foreground">{l.reportedName}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {l.holderAddress.slice(0, 6)}…{l.holderAddress.slice(-6)}
                </span>
                <span className="font-sans text-xs text-muted-foreground">{AGENT_STATUS[l.status] ?? l.status}</span>
              </div>
              {l.status === "proof_verified" && (
                <Pressable
                  onPress={() => agent.checkRegistry(l.id)}
                  disabled={agent.busy}
                  accessibilityLabel={`Check registry transaction for ${l.reportedName}`}
                >
                  <span className="p-2 font-sans text-sm text-foreground">Check</span>
                </Pressable>
              )}
              {l.status !== "revoked" && (
                <Pressable
                  onPress={() => agent.unlink(l.id)}
                  disabled={agent.busy}
                  accessibilityLabel={`Revoke ${l.reportedName}`}
                >
                  <span className="p-2 font-sans text-sm text-danger">Revoke</span>
                </Pressable>
              )}
            </ListRow>
          ))}
        </div>
        {agent.links.length === 0 && <p className="px-6 pb-4 text-xs text-muted-foreground">None connected.</p>}
      </Section>

      {mcps.length > 0 && (
        <Section>
          <SectionHead className="py-3">
            <Label>AI assistants (MCP)</Label>
          </SectionHead>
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
        </Section>
      )}

      <BottomSheet
        visible={connectOpen}
        title="Connect Agent"
        onClose={close}
        scrimLabel="Close connect agent"
      >
        {!agent.request ? (
          <>
            <p className="text-xs text-muted-foreground">Binance Agent ID · name is a label, not resolved.</p>
            <TextField value={name} onChangeText={setName} placeholder="Name, e.g. ifal.ai" />
            <TextField value={holder} onChangeText={setHolder} placeholder="Holder address 0x…" />
            <UIButton
              title="Prepare signing request"
              onPress={() => agent.start({ reportedName: name, holderAddress: holder })}
              disabled={agent.busy}
            />
          </>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Sign in the wallet that holds {agent.request.holderAddress.slice(0, 6)}…, then paste the signature.
            </p>
            <pre className="max-h-32 overflow-auto rounded-md border border-line bg-card p-3 font-mono text-xs text-foreground">
              {JSON.stringify(agent.request.typedData, null, 2)}
            </pre>
            <Pressable onPress={() => void navigator.clipboard?.writeText(JSON.stringify(agent.request?.typedData, null, 2))}>
              <span className="font-sans text-xs text-muted-foreground">Copy request</span>
            </Pressable>
            <TextField value={signature} onChangeText={setSignature} placeholder="Signature: 65 bytes hex, or 64 + recovery" />
            <TextField value={txHash} onChangeText={setTxHash} placeholder="Registry tx hash (optional)" />
            <UIButton
              title="Attach"
              onPress={() => agent.finish({ signature, registryTxHash: txHash || undefined })}
              disabled={agent.busy}
            />
          </>
        )}
        {agent.error && <p className="text-sm text-danger">{agent.error}</p>}
        <UIButton title="Close" onPress={close} />
      </BottomSheet>
    </div>
  );
}
