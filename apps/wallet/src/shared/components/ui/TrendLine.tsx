export function TrendLine({ values, positive, className = 'h-10 w-20' }: { values: number[]; positive: boolean | null; className?: string }) {
  if (values.length < 2) return <span className={`${className} inline-block`} aria-hidden />;
  const min = Math.min(...values), span = Math.max(...values) - min || 1;
  const points = values.map((v, i) => `${i / (values.length - 1) * 100},${36 - (v - min) / span * 32}`).join(' ');
  return <svg viewBox="0 0 100 40" preserveAspectRatio="none" className={`${className} ${positive === null ? 'text-muted-foreground' : positive ? 'text-success' : 'text-danger'}`} role="img" aria-label="7-day price trend">
    <polyline points={points} stroke="currentColor" strokeWidth="1.5" fill="none" vectorEffect="non-scaling-stroke" />
  </svg>;
}
