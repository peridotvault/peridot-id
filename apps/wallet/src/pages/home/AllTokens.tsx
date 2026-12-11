import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { CoinRows } from "../../feat/chain/components/AssetSection";
import type { Coin, InsightSnapshot } from "../../feat/chain/utils/coins";

// Every token the wallet holds: Home lists the five largest, this page lists
// all of them. Spam drops are already gone from the snapshot Home publishes.
export function AllTokens({
  onDone,
  snapshot,
  onOpenCoin,
}: {
  onDone: () => void;
  /** Home's loaded portfolio; null only before Home has painted. */
  snapshot: InsightSnapshot | null;
  onOpenCoin: (coin: Coin) => void;
}) {
  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 pb-0">
          <PushHeader onBack={onDone} title="Tokens" />
        </SectionHead>
      </Section>
      <Section>
        <CoinRows
          coins={snapshot?.coins ?? []}
          currency={snapshot?.currency ?? "IDR"}
          rates={snapshot?.rates ?? null}
          onOpenCoin={onOpenCoin}
        />
      </Section>
    </div>
  );
}
