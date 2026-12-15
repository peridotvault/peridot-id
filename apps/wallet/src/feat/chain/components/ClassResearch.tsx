import { Card } from '../../../shared/components/ui/Card';
import { AmountRow } from '../../../shared/components/ui/AmountRow';
import { formatFixed } from '../../../shared/data/currency';
import { classResearch, horizonEvidence } from '../utils/horizonEvidence';
import { ASSET_STANDARDS, type StandardKey } from '../utils/assetStandards';
import { RiskIndicator } from './RiskIndicator';
const pct = (n: number) => `${formatFixed(n * 100, 1)}%`;

export function ClassResearch({ selected }: { selected: StandardKey }) {
  const research = classResearch(selected);
  return (
    <div className="mb-4 flex flex-col gap-3">
      <Card className="flex flex-col gap-3 p-4">
        <AmountRow label="Internal risk preset / 10" value={<RiskIndicator score={ASSET_STANDARDS[selected].risk} />} />
        <p className="text-xs leading-5 text-muted-foreground">{research.note}</p>
        {selected !== 'cash' && <AmountRow label="Failure stress · affected position" value="−100%" />}
        {selected !== 'cash' && <p className="text-xs text-muted-foreground">A separate zero-recovery stress, not a forecast or an estimated failure probability. For gold tokens and funds this includes instrument/custody failure, not the gold price falling to zero.</p>}
        {research.sources.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground underline hover:text-foreground">{source.title}</a>)}
      </Card>
      {[1, 3, 5, 10].map((years) => {
        const s = horizonEvidence(selected, years);
        return s ? <Card key={years} className="flex flex-col gap-2 p-4">
          <span className="text-sm font-semibold">{years}-year historical windows</span>
          <AmountRow label="Median cumulative return" value={pct(s.median)} />
          <AmountRow label="P10–P90" value={`${pct(s.low)} to ${pct(s.high)}`} />
          <AmountRow label="Windows ending in loss" value={`${s.losses}/${s.count} (${pct(s.losses / s.count)})`} />
          <AmountRow label={`Worst · ${s.worst.start}–${s.worst.end}`} value={pct(s.worst.value)} />
        </Card> : null;
      })}
      {horizonEvidence(selected, 1) && <p className="text-xs leading-5 text-muted-foreground">{['cryptoMid', 'cryptoSmall', 'cryptoMicro'].includes(selected)
        ? 'CoinGecko Pro monthly histories for a current cap-band sample, pooled per individual coin (not a rebalanced index), 2013 to 2026. Curated faded/failed coins included; coins without provider history are excluded. Very wide dispersion and heavy losses; limited evidence, not a forecast.'
        : ['cryptoLarge', 'cryptoEtf'].includes(selected)
        ? 'Yahoo Finance monthly closes of 26 major crypto assets, equal-weight monthly-rebalanced basket, 2014-10 to 2026-11. Overlapping rolling monthly windows; delisted coins without data are excluded. Limited proxy, not a forecast or future probability. Nominal USD, before fees and tax.'
        : selected === 'equityMid'
          ? 'Yahoo Finance IJH adjusted close (S&P MidCap 400 ETF), 2000-06 to 2026-11. Overlapping rolling monthly windows; index fund proxy, nominal USD, dividends included in adjusted close, before tax and fees.'
          : selected === 'leveraged'
            ? 'Yahoo Finance adjusted closes of TQQQ, SQQQ, UPRO and SPXU in an equal-weight monthly-rebalanced basket, 2010-03 to 2026-11. Daily-reset funds are path dependent; illustrative evidence, not a buy-and-hold forecast.'
            : 'NYU Stern annual data, 1972–2025. Overlapping calendar-year windows; nominal USD, before fees, tax and inflation. Historical frequencies are not future probabilities. Intrayear drawdowns and instrument failures are not captured. Index proxies are portfolios, not individual asset ratings.'}</p>}
    </div>
  );
}
