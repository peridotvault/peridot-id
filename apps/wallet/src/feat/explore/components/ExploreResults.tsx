import type { ExploreAsset } from '@peridotvault/pid-types';
import type { Currency, Rates } from '../../../shared/data/currency';
import { SkeletonRow, SkeletonStatus } from '../../../shared/components/ui/Skeleton';
import { UIButton } from '../../../shared/components/ui/UIButton';
import { ExploreFeed } from './ExploreFeed';

export function ExploreResults({
  items,
  loading,
  error,
  retry,
  onSelect,
  limit,
  skeletonRows = 3,
  currency,
  rates,
}: {
  items: ExploreAsset[];
  loading: boolean;
  error: boolean;
  retry: () => void;
  onSelect: (asset: ExploreAsset) => void;
  limit?: number;
  skeletonRows?: number;
  currency: Currency;
  rates: Rates | null;
}) {
  if (items.length === 0) {
    if (loading) {
      return <SkeletonStatus label="Loading markets" className="flex flex-col">
        {Array.from({ length: skeletonRows }, (_, i) => <SkeletonRow key={i} logo />)}
      </SkeletonStatus>;
    }
    if (error) {
      return <div className="flex flex-col items-start gap-3 px-6 py-3">
        <p role="alert" className="font-sans text-xs text-muted-foreground">Could not load market data.</p>
        <UIButton title="Try again" onPress={retry} />
      </div>;
    }
    return <p className="px-6 py-3 font-sans text-xs text-muted-foreground">No assets available right now.</p>;
  }
  return <>
    <ExploreFeed items={limit === undefined ? items : items.slice(0, limit)} onSelect={onSelect} currency={currency} rates={rates} />
    {error && <p role="alert" className="px-6 pb-3 font-sans text-xs text-muted-foreground">Could not refresh market data.</p>}
  </>;
}
