import type { ReactNode } from "react";

/** Placeholder with the real block's size, so the page never jumps on load. */
export function SkeletonBlock({ className }: { className: string }) {
  return <div aria-hidden className={`animate-pulse rounded-lg bg-elevated/60 motion-reduce:animate-none ${className}`} />;
}

/** Loading row: same height and columns as the real ListRow, so nothing jumps. */
export function SkeletonRow({ logo }: { logo?: boolean }) {
  return (
    <div aria-hidden className="flex items-center gap-3 px-[var(--content-pad,1.5rem)] py-3">
      {logo && <SkeletonBlock className="h-9 w-9 shrink-0 rounded-full" />}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <SkeletonBlock className="h-4 w-2/5" />
        <SkeletonBlock className="h-3 w-1/4" />
      </div>
      {logo && (
        <div className="flex shrink-0 flex-col items-end gap-2">
          <SkeletonBlock className="h-4 w-16" />
          <SkeletonBlock className="h-3 w-10" />
        </div>
      )}
    </div>
  );
}

/** One status announcement for a whole skeleton page (the blocks are decorative). */
export function SkeletonStatus({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={className}>
      {children}
    </div>
  );
}
