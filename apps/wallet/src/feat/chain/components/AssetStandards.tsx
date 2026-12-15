import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@peridotvault/pid-ui';
import { Card } from '../../../shared/components/ui/Card';
import { Pressable } from '../../../shared/components/ui/Pressable';
import { formatFixed } from '../../../shared/data/currency';
import { SORTED_ASSET_STANDARDS, type StandardKey } from '../utils/assetStandards';

import { RiskIndicator } from './RiskIndicator';
import { horizonEvidence } from '../utils/horizonEvidence';

export function AssetStandards({ onSelect, count }: {
  onSelect: (key: StandardKey | 'unclassified') => void;
  count: (key: StandardKey | 'unclassified') => string;
}) {
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <Table className="min-w-[900px] text-sm tabular-nums">
          <TableHeader><TableRow>
            <TableHead className="p-3 whitespace-nowrap">Risk / 10</TableHead>
            <TableHead className="p-3">Asset class</TableHead>
            <TableHead className="p-3">Assets</TableHead>
            {[1, 3, 5, 10].map((y) => <TableHead key={y} className="p-3 text-right">{y}Y · P10–P90</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {SORTED_ASSET_STANDARDS.map(([key, model]) => (
              <TableRow key={key} className="relative hover:bg-hover focus-within:bg-hover">
                <TableCell className="p-3"><RiskIndicator score={model.risk} /></TableCell>
                <TableCell className="p-3">
                  <Pressable onPress={() => onSelect(key)} accessibilityLabel={`View assets in ${model.label}`} className="after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-accent">
                    <span className="whitespace-nowrap font-medium">{model.label}</span>
                  </Pressable>
                </TableCell>
                <TableCell className="p-3 text-muted-foreground">{key === 'cash' ? '—' : count(key)}</TableCell>
                {[1, 3, 5, 10].map((years) => {
                  const stats = horizonEvidence(key, years);
                  return <TableCell key={years} className="p-3 text-right whitespace-nowrap">
                    {stats ? <><span className={stats.low < 0 ? 'text-danger' : 'text-muted-foreground'}>{formatFixed(stats.low * 100, 1)}%</span><span className="text-muted-foreground"> to </span>{formatFixed(stats.high * 100, 1)}%</> : key === 'cash' ? '0% nominal' : key === 'stable' ? '0% yield*' : 'Not estimated'}
                  </TableCell>;
                })}
              </TableRow>
            ))}
            <TableRow className="relative hover:bg-hover focus-within:bg-hover">
              <TableCell className="p-3"><RiskIndicator score={null} /></TableCell>
              <TableCell className="p-3"><Pressable onPress={() => onSelect('unclassified')} accessibilityLabel="View unclassified assets" className="after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-accent"><span>Unclassified</span></Pressable></TableCell>
              <TableCell className="p-3">{count('unclassified')}</TableCell>
              <TableCell colSpan={4} className="p-3 text-muted-foreground">Classification data required</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}
