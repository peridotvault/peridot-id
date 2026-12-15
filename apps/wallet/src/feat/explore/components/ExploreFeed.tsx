import type { ExploreAsset } from '@peridotvault/pid-types';
import { ListRow } from '../../../shared/components/ui/ListRow';
import { TrendLine } from '../../../shared/components/ui/TrendLine';
import { formatAmount, formatFixed, type Currency, type Rates } from '../../../shared/data/currency';
import { priceInCurrency } from '../../../shared/data/market';

export function ExploreFeed({ items, onSelect, currency, rates }: {
  items: ExploreAsset[];
  onSelect: (asset: ExploreAsset) => void;
  currency: Currency;
  rates: Rates | null;
}) {
  const priceText = (usd: number | null) => {
    if (usd === null) return '—';
    const value = priceInCurrency(usd, currency, rates);
    return Number.isFinite(value) ? formatAmount(value, currency) : '—';
  };
  return <div className="flex flex-col">
    {items.map((asset) => (
      <ListRow key={asset.id} accessibilityLabel={`View ${asset.name}`} onPress={() => onSelect(asset)} className="grid grid-cols-[auto_minmax(0,1fr)_4rem_minmax(0,1fr)] items-center gap-3 min-[420px]:grid-cols-[auto_minmax(0,1fr)_5rem_minmax(0,1fr)]">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-card">
          {asset.image ? (
            <img src={asset.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
          ) : (
            <span className="font-sans text-xs text-muted-foreground">{asset.symbol.slice(0, 3)}</span>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-sans text-base font-semibold text-foreground">{asset.name}</span>
          <span className="font-sans text-xs text-muted-foreground">{asset.symbol.toUpperCase()}</span>
        </div>
        <div className="flex justify-center">
          <TrendLine
            values={asset.sparkline}
            positive={asset.change7d === null ? null : asset.change7d >= 0}
            className="h-10 w-full"
          />
        </div>
        <div className="flex min-w-0 flex-col items-end gap-0.5 text-right font-sans tabular-nums">
          <span className="text-base font-medium text-foreground">
            {priceText(asset.priceUsd)}
          </span>
          <span className={`text-xs ${asset.change24h === null ? 'text-muted-foreground' : asset.change24h < 0 ? 'text-danger' : 'text-success'}`}>
            {asset.change24h === null ? '—' : `${asset.change24h > 0 ? '+' : ''}${formatFixed(asset.change24h, 2)}%`}
          </span>
        </div>
      </ListRow>
    ))}
  </div>;
}
