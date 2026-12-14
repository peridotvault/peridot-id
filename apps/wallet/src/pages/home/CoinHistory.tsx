import { useState } from "react";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { monthGroups } from "../../shared/data/format";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { usePeridot } from "../../shared/app/AppContext";
import { useCoinHistory } from "../../feat/chain/hooks/useCoinHistory";
import { HistoryDetail, HistoryRow } from "../../feat/chain/components/CoinHistoryRows";
import type { HistoryLine } from "../../feat/chain/utils/coinHistory";
import type { Coin } from "../../feat/chain/utils/coins";

/**
 * One coin's whole History: the same feed the coin screen previews (its five
 * newest rows), one section per month, newest first. A month in the current year
 * needs no year ("January"); a past month carries it ("January 2025").
 */
export function CoinHistory({ coin, onDone }: { coin: Coin; onDone: () => void }) {
  const { peridot } = usePeridot();
  const { lines, busy, error } = useCoinHistory(peridot, coin);
  const [detail, setDetail] = useState<HistoryLine | null>(null);

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 pb-0">
          <PushHeader onBack={onDone} title="History" />
        </SectionHead>
      </Section>

      {error !== null && (
        <Section>
          <SectionHead>
            <p role="alert" className="font-sans text-sm text-danger">{error}</p>
          </SectionHead>
        </Section>
      )}

      {busy && lines.length === 0 ? (
        <Section>
          <SectionHead>
            <p role="status" className="font-sans text-sm text-muted-foreground">Loading…</p>
          </SectionHead>
        </Section>
      ) : lines.length === 0 ? (
        <Section>
          <SectionHead>
            <p className="font-sans text-sm text-muted-foreground">No trades or transfers for this token yet.</p>
          </SectionHead>
        </Section>
      ) : (
        // One block for the whole feed: months are told apart by their heading,
        // not by a rail (a line per month read as a table, not a timeline).
        <Section>
          {monthGroups(lines).map((group) => (
            <div key={group.key}>
              <SectionTitle>{group.label}</SectionTitle>
              <div className="flex flex-col pb-2">
                {group.lines.map((line) => (
                  <HistoryRow key={line.id} line={line} onOpen={setDetail} />
                ))}
              </div>
            </div>
          ))}
        </Section>
      )}

      <HistoryDetail line={detail} coin={coin} onClose={() => setDetail(null)} />
    </div>
  );
}
