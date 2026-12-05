import type { ComponentProps } from "react";
import { cn } from "../../styles/cn";

/**
 * The one panel treatment: grouped content sitting on the page canvas.
 * Surfaces follow the peridotbase landing ramp (brand.md): page
 * `bg-background` (#151515) → panel `bg-card` (#1e1e1e) → control
 * `bg-elevated` (#252525), each one small step lighter than the last, plus
 * `hover:bg-hover` for every interactive fill. Radii follow the landing scale:
 * panels `rounded-lg` (10px), rows `rounded-md`, controls `rounded-sm`,
 * overlays `rounded-xl`.
 */
export const CARD_CLASS = "rounded-lg border border-border bg-card";

export function Card({ className, ...rest }: ComponentProps<"div">) {
  return <div {...rest} className={cn(CARD_CLASS, className)} />;
}
