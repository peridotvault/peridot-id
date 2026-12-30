import type { ReactNode } from "react";

import { styles as s } from "../../styles/theme";
import { TestnetBanner } from "./TestnetBanner";

// App shell. One static column on every viewport (phone, tablet, desktop):
// rail(content) + bottom bar. No side rails, no sidebar — the design is the
// same at every width.
//
// The top bar is page-owned (each tab root renders its own TopBar); the shell
// only draws the rails and the bottom bar.
//
// The page scrolls, not the content column: the bottom bar sticks to the
// viewport edge. That keeps one scrollbar per screen — the window's.
//
// Rails: exactly ONE element owns the vertical frame lines (`s.rail`) — the
// column, the stack box and the overlay must never draw their own, or the
// lines double up one pixel apart (brand.md).
export function AppColumn({
  bottom,
  overlay,
  children,
}: {
  bottom?: ReactNode;
  overlay?: ReactNode;
  children: ReactNode;
}) {
  const body = <div style={s.stackBox} className="flex flex-col">{children}</div>;
  const stickyBottom = "sticky bottom-0 z-20";

  const shell = (
    <div style={s.shell} className="flex flex-1 flex-col">
      <div style={s.rail} className="flex flex-col">
        {body}
        {/* mt-auto: short pages eat the leftover viewport so the bar still sits at the bottom. */}
        <div className={`${stickyBottom} mt-auto`}>{bottom}</div>
      </div>
    </div>
  );
  // The testnet announcement sits above the column and travels with a push
  // overlay so the warning never disappears mid-flow. The wrapper owns the
  // viewport minimum (once, including the banner).
  if (!overlay) {
    return (
      <div className="flex min-h-viewport flex-col">
        <TestnetBanner />
        {shell}
      </div>
    );
  }
  return (
    <div style={s.rootFill} className="flex min-h-viewport flex-col">
      {shell}
      <div style={s.overlayFull} className="flex flex-col">
        <TestnetBanner />
        <div style={s.rail} className="flex flex-col">{overlay}</div>
      </div>
    </div>
  );
}
