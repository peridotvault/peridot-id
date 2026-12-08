import type { ReactNode } from "react";

import { styles as s } from "../../styles/theme";
import { useWideLayout } from "../../hooks/useWideLayout";
import { useThreeColumn } from "../../hooks/useThreeColumn";
import { TestnetBanner } from "./TestnetBanner";

// App shell. One content column everywhere; the chrome around it changes:
//
//   phones (<768)      rail(top + body + bottom tabs)
//   desktop (768–1279) [sidebar(brand + tabs + profile) | rail(body)]
//   wide (>=1280)      [nav(brand + tabs) | rail(body) | info(profile)]
//
// The header exists only on phones: past 768 it would be a second chrome row
// above a sidebar that already carries the brand and the profile.
//
// The page scrolls, not the content column: nav/info/top bar/tab bar stick to
// the viewport edges and only a side column whose own content overflows gets an
// inner scrollbar. That keeps one scrollbar per screen — the window's.
//
// Rails: exactly ONE element owns the vertical frame lines (`s.rail`) — the
// column, the stack box and the overlay must never draw their own, or the
// lines double up one pixel apart (brand.md).
export function AppColumn({
  top,
  side,
  info,
  overlay,
  children,
}: {
  top?: ReactNode;
  side?: ReactNode;
  info?: ReactNode;
  overlay?: ReactNode;
  children: ReactNode;
}) {
  const wide = useWideLayout();
  const three = useThreeColumn();
  const body = <div style={s.stackBox} className="flex flex-col">{children}</div>;
  const stickyTop = "sticky top-0 z-20 bg-background";
  const stickyBottom = "sticky bottom-0 z-20";

  const shell =
    three && info ? (
      <div style={s.shell} className="flex flex-1 flex-col">
        <div style={s.threeCol} className="flex flex-1">
          <div style={s.stickyCol} className="flex max-h-viewport flex-col">{side}</div>
          <div style={s.rail} className="flex flex-col">{body}</div>
          <div style={s.stickyCol} className="flex max-h-viewport flex-col">{info}</div>
        </div>
      </div>
    ) : wide && (top || side) ? (
      <div style={s.shell} className="flex flex-1 flex-col">
        <div style={s.frame} className="flex flex-1 flex-col">
          <div style={s.wideRow} className="flex flex-1">
            <div style={s.stickyCol} className="flex max-h-viewport flex-col">{side}</div>
            <div style={s.contentWrap} className="flex flex-1 flex-col">
              <div style={s.rail} className="flex flex-col">
                {top && <div className={stickyTop}>{top}</div>}
                {body}
              </div>
            </div>
          </div>
        </div>
      </div>
    ) : (
      <div style={s.shell} className="flex flex-1 flex-col">
        <div style={s.rail} className="flex flex-col">
          {top && <div className={stickyTop}>{top}</div>}
          {body}
          {/* mt-auto: short pages eat the leftover viewport so the bar still sits at the bottom. */}
          <div className={`${stickyBottom} mt-auto`}>{side}</div>
        </div>
      </div>
    );
  // The testnet announcement sits above every column (nav, header, info) and
  // travels with a push overlay so the warning never disappears mid-flow.
  // The wrapper owns the viewport minimum (once, including the banner).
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
