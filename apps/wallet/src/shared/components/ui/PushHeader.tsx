import { Fragment, type ReactNode } from "react";

import { BackButton } from "./BackButton";

/**
 * Boilerplate header for every pushed screen. Floating back button on the
 * left, title dead centre, up to three action buttons on the right (icon
 * buttons, "Done", a kebab menu). No description line — copy belongs in the
 * page body. `label` overrides the back button's accessible name (e.g.
 * "Close" on approve flows).
 */
export function PushHeader({
  title,
  onBack,
  label,
  actions,
}: {
  title: ReactNode;
  onBack: () => void;
  label?: string;
  /** Right-side actions, rendered in order. Anything past the third is dropped. */
  actions?: ReactNode[];
}) {
  // 1fr columns on both sides keep the title mathematically centred even
  // when the action cluster is wider than the back button. The outer `py-3`
  // is the header's own vertical padding — callers add `pt-0` to their padded
  // block so every push page gets the same 12px above and below.
  return (
    <div className="flex flex-col py-3">
      <div className="grid h-12 grid-cols-[1fr_auto_1fr] items-center gap-2">
        {/* Wrapper: grid items stretch, and the icon button must stay 40px. */}
        <div className="flex items-center justify-start">
          <BackButton onPress={onBack} label={label} />
        </div>
        <h1 className="min-w-0 truncate text-center text-xl font-semibold text-foreground">{title}</h1>
        <div className="flex items-center justify-end gap-2">
          {actions?.slice(0, 3).map((action, i) => (
            <Fragment key={i}>{action}</Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}
