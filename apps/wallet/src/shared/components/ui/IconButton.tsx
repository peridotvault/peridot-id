import type { ReactNode } from "react";

import { Pressable } from "./Pressable";
import { cn } from "../../styles/cn";

// Icon-only button, used by PushHeader actions, the back affordance and sheet
// headers. The skin sits on an inner div: Pressable resets background/border/
// padding inline, so those classes never win on the button itself.
export function IconButton({
  label,
  icon,
  onPress,
  disabled,
  sfx,
  size = "md",
  variant = "filled",
  expanded,
}: {
  label: string;
  icon: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  /** UI sound override, e.g. `close` on a drawer's dismiss button. */
  sfx?: "close" | "scrim" | "action";
  /** `sm` = 32px square, for controls docked inside a sheet. */
  size?: "md" | "sm";
  /** `ghost` = no fill or border, muted glyph: a dismiss sitting in a header. */
  variant?: "filled" | "ghost";
  expanded?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      sfx={sfx}
      style={{ flexDirection: "row" }}
    >
      <div
        className={cn(
          "flex items-center justify-center rounded-md",
          size === "sm" ? "h-8 w-8" : "h-10 w-10",
          variant === "ghost"
            ? "text-muted-foreground hover:bg-hover hover:text-foreground"
            : "border border-border bg-elevated hover:bg-hover",
          disabled && "opacity-50",
        )}
      >
        {icon}
      </div>
    </Pressable>
  );
}
