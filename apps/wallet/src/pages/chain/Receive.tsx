import { useState } from "react";
import { Section, SectionHead } from "../../shared/components/ui/Section";

import { usePeridot } from "../../shared/app/AppContext";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Retry } from "../../shared/components/ui/Retry";
import { useNetworkMode } from "../../shared/hooks/useNetworkMode";
import { getSelection } from "../../shared/data/selectedChains";
import { useActivationGate } from "../../feat/chain/hooks/useActivationGate";
import { useCopyAddress } from "../../feat/chain/hooks/useCopyAddress";
import { useDepositTargets } from "../../feat/chain/hooks/useDepositTargets";
import { DepositCardList } from "../../feat/chain/components/DepositCardList";
import { SolActivationModal } from "../../feat/chain/components/SolActivationModal";
import type { DepositTarget } from "../../feat/chain/utils/depositTargets";

export function Receive({ onDone }: { onDone: () => void }) {
  const { peridot } = usePeridot();
  const { targets, reload, loading, error } = useDepositTargets(peridot);
  const { solanaAvailable, testnet } = useNetworkMode();
  const [selectedSol, setSelectedSol] = useState<DepositTarget | null>(null);
  const gate = useActivationGate(peridot);
  const { copiedKey, copy } = useCopyAddress();

  const openSol = (t: DepositTarget) => {
    // ANT-74 + ANT-78: Solana entry renders only when the data-driven gate
    // passes — ignore taps even if a stale target lingers (e.g. mode
    // switched with modal open).
    if (!solanaAvailable) return;
    gate.clearError();
    setSelectedSol(t);
    void gate.refresh();
  };

  // Never claim "not initialized" on an empty list: the account can exist and
  // still have no row (no registered passkey, no deployable contract pair, or
  // a chain selection that excludes every row).
  const emptyHint = !testnet
    ? "Mainnet isn't live yet — no PeridotID program or contracts are deployed there, and this identity has no linked wallet. Turn on Testnet in Settings → Chains for your existing addresses, or link Phantom/MetaMask in Profile → Connected accounts."
    : getSelection().mode === "custom"
      ? "No deposit addresses for the chains you selected — change them in Settings → Chains."
      : !gate.hasPasskey
        ? "Add a passkey (Profile → Passkey) to create your deposit addresses."
        : "No chain is ready for deposits yet.";

  return (
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 flex flex-col gap-4 pb-8">
          <PushHeader onBack={onDone} title="Receive" />
          <p className="text-sm text-muted-foreground">Share an address below. EVM chains share one address everywhere.</p>

          {loading && targets.length === 0 && <p className="text-xs text-muted-foreground">Loading deposit addresses…</p>}

          {!loading && error && (
            <>
              <p role="alert" className="text-xs text-muted-foreground">
                Couldn&apos;t load deposit addresses ({error}).
              </p>
              <Retry onPress={reload} label="Retry loading deposit addresses" />
            </>
          )}

          {!loading && !error && targets.length === 0 && <p className="text-xs text-muted-foreground">{emptyHint}</p>}

          {!solanaAvailable && (
            <p className="text-xs text-muted-foreground">PeridotID Solana deposits are available in Testnet Mode. Linked wallet addresses above/below work on every network.</p>
          )}

          <DepositCardList
            targets={targets}
            solAlert={solanaAvailable && !gate.isActive}
            copiedKey={copiedKey}
            onOpen={openSol}
            onCopy={copy}
          />


          {solanaAvailable && (
            <SolActivationModal
              target={selectedSol}
              gate={gate}
              copiedKey={copiedKey}
              onClose={() => setSelectedSol(null)}
              onCopy={copy}
            />
          )}
        </SectionHead>
      </Section>
    </div>
  );
}
