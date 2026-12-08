import type { ComponentProps } from "react";

// Stacked block of a screen. The container owns the lines (brand.md): the top
// border runs rail to rail, so a Section carries no padding of its own — the
// content inside does (`SectionHead` for titles/text, `px-6` on list rows).
// The first block on a screen passes className="border-t-0".
export function Section({ className, children, ...rest }: ComponentProps<"section">) {
  return (
    <section {...rest} className={`border-t border-line ${className ?? ""}`}>
      {children}
    </section>
  );
}

/**
 * Section heading — the single boilerplate every section uses, drawn from
 * Home's "Tokens" block: 16px above, 8px below, then the section's own content.
 * An `h2` — the screen keeps its single `h1`.
 */
export function SectionTitle({ className, children, ...rest }: ComponentProps<"h2">) {
  return (
    <div className="px-6 pb-2 pt-4">
      <h2 {...rest} className={`font-sans text-lg font-semibold text-foreground ${className ?? ""}`}>
        {children}
      </h2>
    </div>
  );
}

/** Padded text/title block inside a Section. */
export function SectionHead({ className, children, ...rest }: ComponentProps<"div">) {
  return (
    <div {...rest} className={`px-6 py-5 ${className ?? ""}`}>
      {children}
    </div>
  );
}
