import { Card } from "../../../shared/components/ui/Card";
import { AmountRow } from "../../../shared/components/ui/AmountRow";
import { SkeletonBlock } from "../../../shared/components/ui/Skeleton";
import { formatFixed } from "../../../shared/data/currency";
import { historyAsset, type Coin } from "../utils/coins";
import { bucketOf, marketRiskFromSeries } from "../utils/insight";
import { cryptoSize, dailyCloses, priceDiagnostics } from "../utils/insightSimulation";

const percent = (v: number | null) => v === null || !Number.isFinite(v) ? "—" : `${formatFixed(v * 100, 1)}%`;

/** Price diagnostics belong to the held instrument, never a class proxy. */
export function AssetRiskList({ coins, histories }: {
  coins: Coin[];
  histories: Map<string, [number, number][]> | undefined;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs leading-5 text-muted-foreground">
        Each holding is measured separately. Size describes the exposure; it does not determine its risk.
      </p>
      {coins.map((coin) => {
        const id = historyAsset(coin);
        const prices = id ? histories?.get(id) : undefined;
        const points = dailyCloses((prices ?? []).map(([t, value]) => ({ t, value })));
        const market = marketRiskFromSeries(points);
        const diagnostics = priceDiagnostics(points);
        const bucket = bucketOf(coin);
        const size = bucket === "Crypto" ? cryptoSize(coin.market?.stale ? undefined : coin.market?.marketCapUsd)
          : bucket === "Stocks" ? "Company size unavailable" : null;
        return (
          <Card key={coin.key} className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-semibold text-foreground">{coin.symbol || coin.name}</span>
              <span className="text-xs text-muted-foreground">{bucket}{size ? ` · ${size}` : ""}</span>
            </div>
            {histories === undefined ? <SkeletonBlock className="h-20" /> : (
              <>
                <AmountRow label="Market indicator" value={market ? `${market.level} · ${market.score}/10` : "Unavailable"} />
                <AmountRow label="7-day tail loss (ES95)" value={market ? percent(market.es95) : "—"} />
                <AmountRow label="Annualized volatility" value={percent(diagnostics.volatility)} />
                <AmountRow label="Largest observed drawdown" value={percent(diagnostics.drawdown)} />
                <p className="text-xs leading-5 text-muted-foreground">
                  {diagnostics.days ? `${diagnostics.days} daily closes${market ? ` · ${market.observations} overlapping 7-day observations` : ""}. Experimental, short history.` : "Price history unavailable for this instrument."}
                  {" "}Overall risk: Unrated. Liquidity and structural evidence are not assessed.
                </p>
              </>
            )}
          </Card>
        );
      })}
      {coins.length === 0 && <Card className="p-4 text-sm text-muted-foreground">No token holdings to assess. Cash is shown in allocation.</Card>}
    </div>
  );
}
