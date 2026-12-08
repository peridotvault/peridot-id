import type { ReactNode } from "react";

import { Pressable } from "./Pressable";

// Icon-only button, used for PushHeader actions and the back affordance.
// The skin sits on an inner div: Pressable resets background/border/padding
// inline, so those classes never win on the button itself.
export function IconButton({
  label,
  icon,
  onPress,
  disabled,
  sfx,
  size = "md",
}: {
  label: string;
  icon: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  /** UI sound override, e.g. `close` on a drawer's dismiss button. */
  sfx?: "close" | "scrim" | "action";
  /** `sm` = 32px square, for controls docked inside a sheet footer. */
  size?: "md" | "sm";
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={label}
      sfx={sfx}
      style={{ flexDirection: "row" }}
    >
      <div
        className={`flex ${
          size === "sm" ? "h-8 w-8" : "h-10 w-10"
        } items-center justify-center rounded-md border border-border bg-elevated hover:bg-hover ${
          disabled ? "opacity-50" : ""
        }`}
      >
        {icon}
      </div>
    </Pressable>
  );
}
