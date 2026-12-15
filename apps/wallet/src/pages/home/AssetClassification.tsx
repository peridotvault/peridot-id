import { useEffect, useRef, useState } from 'react';
import { ClassResearch } from '../../feat/chain/components/ClassResearch';
import { AssetStandards } from '../../feat/chain/components/AssetStandards';
import { useClassificationCatalog } from '../../feat/chain/hooks/useClassificationCatalog';
import { ASSET_STANDARDS, type StandardKey } from '../../feat/chain/utils/assetStandards';
import type { Coin, InsightSnapshot } from '../../feat/chain/utils/coins';
import { PushHeader } from '../../shared/components/ui/PushHeader';
import { Section, SectionHead } from '../../shared/components/ui/Section';
import { BottomSheet } from '../../shared/components/ui/BottomSheet';
import { Card } from '../../shared/components/ui/Card';
import { ListRow, RowTile } from '../../shared/components/ui/ListRow';
import { InfoPopover } from '../../shared/components/ui/InfoPopover';
import { UIButton } from '../../shared/components/ui/UIButton';

const EMPTY: Coin[] = [];
type Selection = StandardKey | 'unclassified';
function selectedClass(): Selection | null {
  const key = new URLSearchParams(window.location.search).get('class');
  return key === 'unclassified' || (key !== null && Object.hasOwn(ASSET_STANDARDS, key)) ? key as Selection : null;
}

export function AssetClassification({ onDone, snapshot }: { onDone: () => void; snapshot: InsightSnapshot | null }) {
  const catalog = useClassificationCatalog(snapshot?.coins ?? EMPTY);
  const [selected, setSelected] = useState(selectedClass);
  const pushed = useRef(false);
  useEffect(() => {
    const sync = () => { setSelected(selectedClass()); pushed.current = false; };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const select = (key: Selection) => {
    const url = new URL(window.location.href);
    url.searchParams.set('class', key);
    window.history.pushState(window.history.state, '', url);
    pushed.current = true;
    setSelected(key);
  };
  const close = () => {
    if (pushed.current) { window.history.back(); return; }
    const url = new URL(window.location.href);
    url.searchParams.delete('class');
    window.history.replaceState(window.history.state, '', url);
    setSelected(null);
  };
  const rows = catalog.assets.filter((a) => selected === 'unclassified' ? a.classification === null : a.classification === selected);
  const label = selected === 'unclassified' ? 'Unclassified' : selected ? ASSET_STANDARDS[selected].label : '';
  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pb-0 pt-0">
          <PushHeader title="Asset classification" onBack={onDone} actions={[
            <InfoPopover key="methodology" label="About classification">
              <p>Return columns show historical P10–P90 cumulative outcomes over 1/3/5/10-year holding periods, using NYU Stern data for 1972–2025. They are not forecasts. The 1–10 risk numbers remain unvalidated product presets. Bands: 1–2 Very Low, 3–4 Low, 5–6 Moderate, 7–8 High, 9–10 Very High. This 1–10 product scale is not the PRIIPs 1–7 standard. Click a row for evidence, loss frequency and source links.</p>
              <p>Listed assets come from the visible token registry and available holdings, not a global market directory. Missing size or mechanism metadata stays unclassified. Cash is not a coin.</p>
              <p>Crypto cap: large ≥ $10B; mid $1–10B; small $100M–1B; micro below $100M. Stocks use the underlying company cap, never token cap. Large cap does not establish blue-chip status.</p>
            </InfoPopover>,
          ]} />
        </SectionHead>
      </Section>
      <SectionHead className="flex flex-col gap-3 pt-0">
        <p className="text-xs text-muted-foreground">Historical holding-period ranges. Select a class for loss statistics, research and coins.</p>
        <AssetStandards onSelect={select} count={(key) => catalog.loading ? '…' : catalog.error ? '—' : String(catalog.assets.filter((a) => key === 'unclassified' ? a.classification === null : a.classification === key).length)} />
        {catalog.error && <Card className="flex flex-col gap-3 p-4"><p className="text-sm text-muted-foreground">Could not load the asset catalog.</p><UIButton title="Try again" onPress={catalog.retry} /></Card>}
      </SectionHead>
      {selected && <BottomSheet visible title={label} onClose={close}>
        {selected !== 'unclassified' && <ClassResearch selected={selected} />}
        {catalog.loading ? <p role="status" className="text-sm text-muted-foreground">Loading registered coins…</p>
          : catalog.error ? <Card className="flex flex-col gap-3 p-4"><p>Could not load registered coins.</p><UIButton title="Try again" onPress={catalog.retry} /></Card>
          : <Card className="overflow-hidden">
              {rows.map((asset) => <ListRow key={asset.key}><RowTile><span className="text-xs">{asset.symbol.slice(0, 3)}</span></RowTile><div className="min-w-0"><p className="text-sm font-medium">{asset.symbol}</p><p className="break-words text-xs text-muted-foreground">{asset.name}</p></div></ListRow>)}
              {rows.length === 0 && <p className="p-4 text-sm text-muted-foreground">{selected === 'cash' ? 'Cash has no coin list.' : 'No registered coins currently have enough data to be assigned to this class.'}</p>}
            </Card>}
      </BottomSheet>}
    </div>
  );
}
