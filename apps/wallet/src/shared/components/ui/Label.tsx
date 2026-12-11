import { Label as SdkLabel } from "@ui-sdk/react/label";
import type { ReactNode } from "react";
import { cn } from "../../styles/cn";

// One field caption for the whole wallet: small muted text, sentence case —
// the wallet never sets copy in caps (brand.md). ui-sdk's Label carries the
// name/press-through behavior; without `htmlFor` it renders a plain <span>.
export function Label({
  children,
  htmlFor,
  className,
}: {
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  // `block` keeps a caption on its own line inside a flex column.
  const cls = cn("block text-xs font-medium text-muted-foreground", className);
  return (
    <SdkLabel {...(htmlFor ? { htmlFor } : { render: <span /> })} className={cls}>
      {children}
    </SdkLabel>
  );
}
