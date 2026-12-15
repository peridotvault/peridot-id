import type { ReactNode } from 'react';
import type { ExploreScope } from '@peridotvault/pid-types';
import { Section, SectionHead } from '../../shared/components/ui/Section';
import { PushHeader } from '../../shared/components/ui/PushHeader';
import { InfoPopover } from '../../shared/components/ui/InfoPopover';
import { UIButton } from '../../shared/components/ui/UIButton';
import { useExploreFeed } from '../../feat/explore/hooks/useExploreFeed';
import { ExploreResults } from '../../feat/explore/components/ExploreResults';
import { exploreCoin } from '../../feat/explore/utils/coin';
import type { Coin } from '../../feat/chain/utils/coins';
import { useDisplayCurrency } from '../../shared/hooks/useDisplayCurrency';

type Props = { onDone: () => void; onOpenCoin: (coin: Coin) => void };

function CategoryPage({ scope, title, caption, about, onDone, onOpenCoin }: Props & {
  scope: Extract<ExploreScope, 'stocks' | 'etfs'>;
  title: string;
  caption: string;
  about: ReactNode;
}) {
  const feed = useExploreFeed(scope, 'market_cap_desc');
  const { currency, rates } = useDisplayCurrency();
  const open = (asset: Parameters<typeof exploreCoin>[0]) => onOpenCoin(exploreCoin(asset));
  return <div className="flex flex-col">
    <Section className="border-t-0">
      <SectionHead className="pb-0 pt-0">
        <PushHeader
          title={title}
          onBack={onDone}
          actions={[
            <InfoPopover key={`about-${scope}`} label={`About ${title.toLowerCase()}`}>{about}</InfoPopover>,
          ]}
        />
      </SectionHead>
    </Section>
    <Section>
      <SectionHead className="flex items-center justify-between gap-3 py-4">
        <span className="font-sans text-xs text-muted-foreground">{caption}</span>
        <span className="font-sans text-xs text-muted-foreground">{currency}{feed.stale ? ' · Cached' : ''}</span>
      </SectionHead>
      <ExploreResults items={feed.items} loading={feed.loading} error={feed.error} retry={feed.retry} onSelect={open} skeletonRows={4} currency={currency} rates={rates} />
      {feed.hasMore && <div className="px-6 py-4">
        <UIButton title={feed.loading ? 'Loading…' : 'Load more'} disabled={feed.loading} onPress={() => void feed.more()} className="w-full" />
      </div>}
    </Section>
  </div>;
}

export function Stocks(props: Props) {
  return <CategoryPage
    {...props}
    scope="stocks"
    title="Stocks"
    caption="Tokenized stocks & xStocks"
    about={<>
      <p>Tokenized stocks and xStocks from CoinGecko, listed together as onchain instruments. The chain label shows the primary network reported by CoinGecko.</p>
      <p>Prices are market data, not your PnL. Discovery does not enable trading; xStocks do not confer shareholder voting rights.</p>
    </>}
  />;
}

export function Etfs(props: Props) {
  return <CategoryPage
    {...props}
    scope="etfs"
    title="ETFs"
    caption="Tokenized ETFs"
    about={<>
      <p>Tokenized exchange-traded funds from CoinGecko&apos;s ETF category, listed as onchain instruments. The chain label shows the primary network reported by CoinGecko.</p>
      <p>Prices are market data, not your PnL. Discovery does not enable trading or confer any fund-shareholder rights.</p>
    </>}
  />;
}
