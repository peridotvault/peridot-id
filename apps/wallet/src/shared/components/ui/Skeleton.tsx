import type { ReactNode } from "react";

/** Placeholder with the real block's size, so the page never jumps on load. */
export function SkeletonBlock({ className }: { className: string }) {
  return <div aria-hidden className={`animate-pulse rounded-lg bg-elevated/60 motion-reduce:animate-none ${className}`} />;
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
