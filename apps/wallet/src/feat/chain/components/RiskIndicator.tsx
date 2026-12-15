import { riskPresentation } from '../utils/riskPresentation';

export function RiskIndicator({ score }: { score: number | null }) {
  const { label, tone } = riskPresentation(score);
  return <span className={`inline-flex items-baseline gap-2 whitespace-nowrap text-sm ${tone}`}>
    {label !== 'Unrated' && <span className="font-semibold tabular-nums">{score}</span>}
    <span className="text-xs">{label}</span>
  </span>;
}
