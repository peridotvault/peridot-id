import type { ReactNode } from "react";
import { Toast, ToastClose, ToastDescription, ToastTitle, type ToastType } from "@ui-sdk/react/toast";
import { CircleAlert, CircleCheck, CircleX, Info, LoaderCircle, X } from "../icons";

// ui-sdk owns the toast behavior (queue, timers, swipe, live region); this is
// the brand renderer the app's `OverlayHost` shows. Call `toast("…")` from
// anywhere, or `toast.success/.error/.warning/.info/.loading` for a typed one —
// the host is mounted once in App.tsx.
export { toast } from "@ui-sdk/react/toast";

// One colored mark per type (shadcn/sonner shape: tinted icon, neutral card).
// Loading spins, so a slow promise never looks stuck.
const MARK: Record<ToastType, ReactNode> = {
  default: null,
  success: <CircleCheck size={16} aria-hidden="true" className="shrink-0 text-success" />,
  error: <CircleX size={16} aria-hidden="true" className="shrink-0 text-danger" />,
  // ponytail: Tailwind amber — add a --color-warning token if the brand ever
  // fixes one (tokens.css must stay byte-identical to styles/theme.ts).
  warning: <CircleAlert size={16} aria-hidden="true" className="shrink-0 text-amber-400" />,
  info: <Info size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />,
  loading: <LoaderCircle size={16} aria-hidden="true" className="shrink-0 animate-spin text-muted-foreground" />,
};

export function ToastBody({ type = "default" }: { type?: ToastType }) {
  return (
    <Toast>
      {MARK[type]}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <ToastTitle className="font-sans text-sm font-semibold text-foreground" />
        <ToastDescription className="font-sans text-xs text-muted-foreground" />
      </div>
      <ToastClose aria-label="Close" className="shrink-0">
        <X size={14} aria-hidden="true" />
      </ToastClose>
    </Toast>
  );
}
