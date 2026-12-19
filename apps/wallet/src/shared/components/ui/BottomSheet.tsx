import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Dialog } from "./Dialog";
import { IconButton } from "./IconButton";
import { BackButton } from "./BackButton";
import { Pressable } from "../ui/Pressable";
import { Section } from "./Section";
import { StyleSheet } from "../../styles/stylesheet";
import { cn } from "../../styles/cn";
import { X } from "../icons";

// Exit animation length (`sheet-shrink` / `sheet-down` in base.css): the sheet
// stays mounted this long after `visible` flips false.
const EXIT_MS = 180;

/** Sheet body padding — the app's content inset (`SectionHead`, list rows).
 *  `SheetSection` cancels it so the rail runs edge to edge. */
const SHEET_PAD = "px-5";

/**
 * One block of a sheet, separated from the block above by the app's section
 * rail (`Section` → `border-t border-line`). The rail runs edge to edge; the
 * content keeps the sheet's side padding. A block that bleeds full width (the
 * line chart) is a plain div, never this. The block above owns `pb-4` and this
 * owns `pt-4`, so the rail sits centred in 32px of space.
 */
export function SheetSection({ className, children, ...rest }: ComponentProps<"section">) {
  return (
    <Section {...rest} className={cn("-mx-5", className)}>
      <div className={cn("flex flex-col gap-3 pt-4", SHEET_PAD)}>{children}</div>
    </Section>
  );
}

// Shared drawer: bottom-docked sheet slides up from the edge, `center` grows
// from its own midline. Both shrink/slide back on close.
// ponytail: marginHorizontal auto is the centering fix — left:0/right:0 alone
// pins an absolute view full-bleed, so maxWidth without it never centers.
export function BottomSheet({
  visible,
  title,
  onClose,
  closeDisabled,
  scrimLabel,
  center,
  onBack,
  backLabel,
  className,
  footer,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  closeDisabled?: boolean;
  scrimLabel?: string;
  /** Center the panel in the viewport instead of docking it to the bottom. */
  center?: boolean;
  /** Left header action for a stepped body; omitted = empty left slot. */
  onBack?: () => void;
  backLabel?: string;
  /** Panel skin/width override (callers may want another surface or max width). */
  className?: string;
  /** Action bar pinned under the scroll area, always in reach of a thumb. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  // The dialog outlives `visible` by one exit animation, so closing plays the
  // exit instead of popping the panel out of existence.
  const [mounted, setMounted] = useState(visible);
  useEffect(() => {
    if (visible) {
      setMounted(true);
      return;
    }
    const t = setTimeout(() => setMounted(false), EXIT_MS);
    return () => clearTimeout(t);
  }, [visible]);

  return (
    <Dialog open={mounted} onDismiss={onClose} label={title} dismissible={!closeDisabled}>
      <Pressable
        style={styles.scrim}
        className={visible ? "scrim-in" : "scrim-out"}
        onPress={closeDisabled ? undefined : onClose}
        accessibilityLabel={scrimLabel ?? `Close ${title}`}
        sfx="scrim"
      />
      <div
        className={cn(
          // The panel scrolls, not an inner body: the scrollbar then runs the
          // sheet's full height. The header and footer ride along as sticky
          // bars so both stay reachable.
          "flex flex-col absolute left-0 right-0 mx-auto max-h-[90%] w-full max-w-[576px] overflow-y-auto overflow-x-hidden bg-background shadow-2xl",
          center
            ? "top-1/2 -translate-y-1/2 rounded-xl border border-border"
            : "bottom-0 self-center rounded-t-xl border-t border-border",
          visible ? (center ? "sheet-grow" : "sheet-up") : center ? "sheet-shrink" : "sheet-down",
          className,
        )}
      >
        {/* One content inset for every drawer: 20px on all four sides (no
            gutter, no per-block py/px split). Back slot left, centered title,
            close right; empty 32px slots keep the title centered. */}
        <div className="flex flex-col gap-4 p-5 [--content-pad:1.25rem]">
          <div className="sticky top-0 z-10 flex shrink-0 items-center gap-2 bg-background">
            <div className="flex w-8 shrink-0 items-center justify-start">
              {onBack ? <BackButton onPress={onBack} label={backLabel ?? "Back"} size="sm" /> : null}
            </div>
            <span className="min-w-0 flex-1 truncate text-center font-sans text-base font-semibold text-foreground">
              {title}
            </span>
            <div className="flex w-8 shrink-0 items-center justify-end">
              <IconButton
                size="sm"
                variant="ghost"
                label={`Close ${title}`}
                sfx="close"
                icon={<X size={18} />}
                onPress={onClose}
                disabled={closeDisabled}
              />
            </div>
          </div>
          <div className="flex flex-col gap-4">{children}</div>
          {footer ? <div className="sticky bottom-0 z-10 shrink-0 bg-background pt-3">{footer}</div> : null}
        </div>
      </div>
    </Dialog>
  );
}

// The scrim keeps a stylesheet: it is a Pressable whose dim background must
// beat the shim's inline `background: none` — no class can do that.
const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0, 0, 0, 0.72)" },
});
