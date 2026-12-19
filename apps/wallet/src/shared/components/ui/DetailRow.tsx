import type { ReactNode } from "react";

// One read-only detail line on a detail screen (status, dates, ids), already
// padded for a list inside a Section (rows carry no rail of their own). Both
// halves are the same size — only the colour separates them; a smaller label
// reads as nested detail, and a detail row is not nested.
export function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-[var(--content-pad,1.5rem)] py-3">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="select-text text-right font-sans text-sm text-foreground">{value}</span>
    </div>
  );
}
