import { useEffect, useState } from 'react';
import type { ExploreAsset, RwaDetail, RwaIssuerToken, RwaMarket } from '@peridotvault/pid-types';
import { BottomSheet, SheetSection } from '../../../shared/components/ui/BottomSheet';
import { DetailRow } from '../../../shared/components/ui/DetailRow';
import { Label } from '../../../shared/components/ui/Label';
import { ListRow } from '../../../shared/components/ui/ListRow';
import { Section, SectionTitle } from '../../../shared/components/ui/Section';
import { SkeletonRow, SkeletonStatus } from '../../../shared/components/ui/Skeleton';
import { UIButton } from '../../../shared/components/ui/UIButton';
import { formatAmount, formatCompact, formatFixed, type Currency, type Rates } from '../../../shared/data/currency';
import { priceInCurrency } from '../../../shared/data/market';
import { rwaDetail, rwaList } from '../../../shared/data/explore';
import { exploreCoin } from '../utils/coin';
import { useDisplayCurrency } from '../../../shared/hooks/useDisplayCurrency';

const TYPE_LABEL: Record<RwaMarket['assetType'], string> = { stock: 'Stock', etf: 'ETF', commodity: 'Commodity' };
function authority(v: boolean | null): string {
  return v === null ? 'Unknown' : v ? 'Yes' : 'No';
}

type ExploreCoin = ReturnType<typeof exploreCoin>;

function TokenCoin(token: RwaIssuerToken): ExploreCoin {
  const asset: ExploreAsset = {
    id: token.id, symbol: token.symbol, name: token.name, image: token.image,
    priceUsd: token.priceUsd, marketCapUsd: token.marketCapUsd, volumeUsd24h: token.volumeUsd24h,
    change24h: null, change7d: null, rank: null, updatedAt: null, sparkline: [], chain: token.chain,
  };
  return exploreCoin(asset);
}

function money(usd: number | null, currency: Currency, rates: Rates | null, compact = false): string {
  if (usd === null) return '—';
  const value = priceInCurrency(usd, currency, rates);
  if (!Number.isFinite(value)) return '—';
  return compact ? formatCompact(value, currency) : formatAmount(value, currency);
}

function RwaSheet({ id, onClose, onOpenCoin }: { id: string | null; onClose: () => void; onOpenCoin: (coin: ExploreCoin) => void }) {
  const [state, setState] = useState<{ id: string | null; detail: RwaDetail | null; error: boolean }>({ id: null, detail: null, error: false });
  const { currency, rates } = useDisplayCurrency();
  useEffect(() => {
    if (!id) return;
    let live = true;
    setState({ id, detail: null, error: false });
    rwaDetail(id).then((detail) => { if (live) setState({ id, detail, error: false }); })
      .catch(() => { if (live) setState({ id, detail: null, error: true }); });
    return () => { live = false; };
  }, [id]);
  const detail = state.id === id ? state.detail : null;
  return <BottomSheet visible={id !== null} title={detail ? `${detail.name} (${detail.symbol})` : 'Tokenized asset'} onClose={onClose}>
    {!detail && !state.error && <SkeletonStatus label="Loading tokenized asset" className="flex flex-col px-5 py-4">
      {Array.from({ length: 3 }, (_, i) => <SkeletonRow key={i} logo />)}
    </SkeletonStatus>}
    {state.error && state.id === id && <div className="flex flex-col items-start gap-3 px-5 py-4">
      <p role="alert" className="font-sans text-xs text-muted-foreground">Could not load tokenized asset data.</p>
      <UIButton title="Close" onPress={onClose} />
    </div>}
    {detail && <>
      <SheetSection>
        <Label>Aggregated tokenized market</Label>
        <DetailRow label="Price" value={money(detail.priceUsd, currency, rates)} />
        <DetailRow label="Market cap" value={money(detail.marketCapUsd, currency, rates, true)} />
        <DetailRow label="24h volume" value={money(detail.volumeUsd24h, currency, rates, true)} />
        <DetailRow label="24h change" value={detail.change24h === null ? '—' : `${detail.change24h > 0 ? '+' : ''}${formatFixed(detail.change24h, 2)}%`} />
        <p className="font-sans text-xs text-muted-foreground">Aggregated tokenized market data from CoinGecko, not exchange quotes or financial advice.</p>
      </SheetSection>
      <SheetSection>
        <Label>Issuers &amp; tokens</Label>
        {detail.tokens.length === 0 && <p className="font-sans text-xs text-muted-foreground">No issuer tokens listed.</p>}
        {detail.tokens.map((token) => <ListRow key={token.id} accessibilityLabel={`View ${token.name}`} onPress={() => { onClose(); onOpenCoin(TokenCoin(token)); }}>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-sans text-sm font-medium text-foreground">{token.name}</span>
            <span className="font-sans text-xs text-muted-foreground">{[token.symbol.toUpperCase(), token.issuerName, token.chain].filter(Boolean).join(' · ')}</span>
          </div>
        </ListRow>)}
      </SheetSection>
      {detail.solanaMarkets.map((market) => <SheetSection key={market.mint}>
        <Label>Solana mint {market.mint.slice(0, 4)}…{market.mint.slice(-4)}</Label>
        <DetailRow label="Holders" value={market.holders === null ? '—' : String(market.holders)} />
        <DetailRow label="Top-10 share" value={market.top10Share === null ? '—' : `${formatFixed(market.top10Share, 1)}%`} />
        <DetailRow label="Mint authority" value={authority(market.mintAuthority)} />
        <DetailRow label="Freeze authority" value={authority(market.freezeAuthority)} />
        {market.pools.map((pool) => <div key={pool.address} className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-sans text-sm text-foreground">{pool.name}</span>
            <span className="font-sans text-xs text-muted-foreground">{pool.dex ?? 'DEX'}</span>
          </div>
          <div className="flex flex-col items-end font-sans text-xs tabular-nums">
            <span className="text-foreground">{money(pool.liquidityUsd, currency, rates, true)} liquidity</span>
            <span className="text-muted-foreground">{money(pool.volumeUsd24h, currency, rates, true)} 24h volume</span>
          </div>
        </div>)}
        {market.pools.length === 0 && <p className="font-sans text-xs text-muted-foreground">No Solana pools for this mint.</p>}
      </SheetSection>)}
    </>}
  </BottomSheet>;
}

export function RwaSection({ onOpenCoin }: { onOpenCoin: (coin: ExploreCoin) => void }) {
  const [state, setState] = useState<{ items: RwaMarket[]; loading: boolean; error: boolean }>({ items: [], loading: true, error: false });
  const [open, setOpen] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { currency, rates } = useDisplayCurrency();
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, error: false }));
    rwaList(1).then((page) => { if (live) setState({ items: page.items.slice(0, 5), loading: false, error: false }); })
      .catch(() => { if (live) setState({ items: [], loading: false, error: true }); });
    return () => { live = false; };
  }, [attempt]);
  return <Section>
    <SectionTitle>Tokenized assets</SectionTitle>
    {state.items.length === 0 && state.loading && <SkeletonStatus label="Loading tokenized assets" className="flex flex-col">
      {Array.from({ length: 3 }, (_, i) => <SkeletonRow key={i} logo />)}
    </SkeletonStatus>}
    {state.items.length === 0 && !state.loading && state.error && <div className="flex flex-col items-start gap-3 px-6 py-3">
      <p role="alert" className="font-sans text-xs text-muted-foreground">Could not load tokenized assets.</p>
      <UIButton title="Try again" onPress={() => setAttempt((n) => n + 1)} />
    </div>}
    {state.items.map((asset) => <ListRow key={asset.id} accessibilityLabel={`View ${asset.name}`} onPress={() => setOpen(asset.id)} className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] items-center gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-card">
        {asset.image ? <img src={asset.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
          : <span className="font-sans text-xs text-muted-foreground">{asset.symbol.slice(0, 3)}</span>}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-sans text-base font-semibold text-foreground">{asset.name}</span>
        <span className="font-sans text-xs text-muted-foreground">{asset.symbol.toUpperCase()} · {TYPE_LABEL[asset.assetType]}</span>
      </div>
      <div className="flex flex-col items-end font-sans tabular-nums">
        <span className="text-base font-medium text-foreground">{money(asset.priceUsd, currency, rates)}</span>
        <span className={`text-xs ${asset.change24h === null ? 'text-muted-foreground' : asset.change24h < 0 ? 'text-danger' : 'text-success'}`}>
          {asset.change24h === null ? '—' : `${asset.change24h > 0 ? '+' : ''}${formatFixed(asset.change24h, 2)}%`}
        </span>
      </div>
    </ListRow>)}
    <RwaSheet id={open} onClose={() => setOpen(null)} onOpenCoin={onOpenCoin} />
  </Section>;
}
