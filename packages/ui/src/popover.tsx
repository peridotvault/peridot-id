import { useEffect, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * Anchored popover chrome shared by the wallet and the dashboard: scrim, panel
 * portaled to <body> (never trapped under a sticky topbar), fixed coordinates
 * from the anchor, grow-in/shrink-out (`.menu-in`/`.menu-out`, `popover.css`),
 * Escape to close. Content is the caller's rows.
 */
export function Popover({
  open,
  onClose,
  anchor,
  label,
  className = "",
  align = "right",
  role = "menu",
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Element the panel hangs from (its bottom-right corner). */
  anchor: RefObject<HTMLElement | null>;
  /** Accessible name of the menu (scrim and panel). */
  label: string;
  className?: string;
  /** Which edge of the anchor the panel lines up with. */
  align?: "right" | "left";
  role?: "menu" | "region";
  children: ReactNode;
}) {
  const [pos, setPos] = useState<CSSProperties | null>(null);
  // Stays mounted through the exit animation instead of vanishing on close.
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      // Room on both sides decides the side: a bottom tab bar anchor has no
      // space below, so the panel flips above it instead of off-screen.
      // Recomputed on resize/rotate while open.
      const place = () => {
        const rect = anchor.current?.getBoundingClientRect();
        if (!rect) return;
        const gap = 8;
        const spaceBelow = window.innerHeight - rect.bottom - gap;
        const spaceAbove = rect.top - gap;
        const below = spaceBelow >= 320 || spaceBelow >= spaceAbove;
        const maxHeight = Math.max(200, below ? spaceBelow : spaceAbove);
        const shared = {
          position: "fixed" as const,
          maxHeight,
          overflowY: "auto" as const,
          ...(align === "left"
            ? { left: Math.max(8, rect.left) }
            : { right: Math.max(8, window.innerWidth - rect.right) }),
        };
        setPos(below ? { ...shared, top: rect.bottom + gap } : { ...shared, bottom: window.innerHeight - rect.top + gap });
      };
      place();
      window.addEventListener("resize", place);
      return () => window.removeEventListener("resize", place);
    }
    setPos(null);
    const timer = setTimeout(() => setMounted(false), 140);
    return () => clearTimeout(timer);
  }, [open, anchor, align]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!mounted || !pos) return null;
  return createPortal(
    <>
      <button
        type="button"
        aria-label={`Close ${label}`}
        data-sfx="scrim"
        onClick={onClose}
        className={`fixed inset-0 z-40 cursor-default bg-black/60 backdrop-blur-sm ${open ? "scrim-in" : "scrim-out"}`}
      />
      <div
        role={role}
        aria-label={label}
        style={pos}
        className={`z-50 flex w-72 flex-col gap-1 rounded-lg border border-line bg-surface p-1 shadow-lg ${open ? "menu-in" : "menu-out"} ${className}`}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}
