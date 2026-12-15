import { useState } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import type { ExploreAsset } from '@peridotvault/pid-types';
import { Section, SectionHead, SectionTitle } from '../../shared/components/ui/Section';
import { InfoPopover } from '../../shared/components/ui/InfoPopover';
import { Pressable } from '../../shared/components/ui/Pressable';
import { ChevronRight } from '../../shared/components/icons';
import { useExploreFeed } from '../../feat/explore/hooks/useExploreFeed';
import { ExploreResults } from '../../feat/explore/components/ExploreResults';
import { RwaSection } from '../../feat/explore/components/RwaSection';
import { exploreCoin } from '../../feat/explore/utils/coin';
import type { Coin } from '../../feat/chain/utils/coins';
import { useDisplayCurrency } from '../../shared/hooks/useDisplayCurrency';

const TABS = { trending: 'trending', losers: 'losers', volume: 'volume_desc' } as const;
type MarketTab = keyof typeof TABS;
const TAB_LABELS: Record<MarketTab, string> = { trending: 'Trending', losers: 'Losers', volume: 'Volume' };
const itemClass = 'min-h-10 whitespace-nowrap rounded-md px-3 font-sans text-sm font-medium text-muted-foreground hover:bg-hover data-checked:bg-elevated data-checked:text-foreground';

export function Explore({ onOpenCoin, onOpenStocks, onOpenEtfs }: { onOpenCoin: (coin: Coin) => void; onOpenStocks: () => void; onOpenEtfs: () => void }) {
  const [tab, setTab] = useState<MarketTab>('trending');
  const markets = useExploreFeed('all', TABS[tab]);
  const stocks = useExploreFeed('stocks', 'market_cap_desc');
  const etfs = useExploreFeed('etfs', 'market_cap_desc');
  const { currency, rates } = useDisplayCurrency();
  const open = (asset: ExploreAsset) => onOpenCoin(exploreCoin(asset));

  return <div className="flex flex-col">
    <Section className="border-t-0">
      <SectionHead className="flex items-center justify-between gap-3 pb-4">
        <h1 className="text-xl font-semibold text-foreground">Explore</h1>
        <InfoPopover label="About Explore">
          <p>Market data comes from CoinGecko. Stocks and ETFs here are tokenized onchain instruments; Stocks includes xStocks. The chain label shows the primary network reported by CoinGecko.</p>
          <p>Trending follows CoinGecko&apos;s trending list. Losers ranks the largest listed assets by 24h change; Volume ranks by 24h traded volume. Price change is not your PnL.</p>
          <p>Tokenized assets group every issuer of the same stock, ETF or commodity with CoinGecko&apos;s aggregated tokenized market data, not exchange quotes.</p>
          <p>Discovery does not register a token in your wallet or enable trading. xStocks do not confer shareholder voting rights.</p>
        </InfoPopover>
      </SectionHead>
    </Section>

    <Section>
      <SectionTitle>Explore Markets</SectionTitle>
      <div className="px-6 pb-2">
        <SegmentedControl
          value={tab}
          onValueChange={(value) => { if (value) setTab(value as MarketTab); }}
          aria-label="Market ranking"
          className="w-max gap-1"
        >
          {Object.entries(TABS).map(([key, label]) => (
            <SegmentedControlItem key={key} value={key} className={itemClass}>{TAB_LABELS[key as MarketTab] ?? label}</SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <ExploreResults items={markets.items} loading={markets.loading} error={markets.error} retry={markets.retry} onSelect={open} limit={5} currency={currency} rates={rates} />
    </Section>

    <Section>
      <SectionTitle>
        <Pressable onPress={onOpenStocks} accessibilityLabel="Show all stocks">
          <span className="flex items-center gap-1">
            Stocks
            <ChevronRight size={18} className="text-muted-foreground" />
          </span>
        </Pressable>
      </SectionTitle>
      <ExploreResults items={stocks.items} loading={stocks.loading} error={stocks.error} retry={stocks.retry} onSelect={open} limit={5} currency={currency} rates={rates} />
    </Section>

    <Section>
      <SectionTitle>
        <Pressable onPress={onOpenEtfs} accessibilityLabel="Show all ETFs">
          <span className="flex items-center gap-1">
            ETFs
            <ChevronRight size={18} className="text-muted-foreground" />
          </span>
        </Pressable>
      </SectionTitle>
      <ExploreResults items={etfs.items} loading={etfs.loading} error={etfs.error} retry={etfs.retry} onSelect={open} limit={5} currency={currency} rates={rates} />
    </Section>

    <RwaSection onOpenCoin={onOpenCoin} />
  </div>;
}
