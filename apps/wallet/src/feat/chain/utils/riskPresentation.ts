import { riskLevelOfScore } from './insight.ts';

// Product v0.1 bands, not a conversion to PRIIPs' separate 1–7 methodology.
export function riskPresentation(score: number | null | undefined) {
  if (score == null || !Number.isInteger(score) || score < 1 || score > 10) {
    return { label: 'Unrated', tone: 'text-muted-foreground', dotTone: 'bg-muted-foreground' };
  }
  const label = riskLevelOfScore(score);
  const tone = score <= 4 ? 'text-success' : score <= 6 ? 'text-risk-moderate' : score <= 8 ? 'text-risk-high' : 'text-danger';
  const dotTone = score <= 4 ? 'bg-success' : score <= 6 ? 'bg-risk-moderate' : score <= 8 ? 'bg-risk-high' : 'bg-danger';
  return { label, tone, dotTone };
}
