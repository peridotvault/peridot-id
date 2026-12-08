import type { ComponentType } from "react";
import { Pressable } from "./Pressable";

/**
 * Quick-action tile — Home's action row and the coin detail hero. The caller
 * owns the grid (Home fits four, coin detail three).
 */
export function ActionTile({
  icon: Icon,
  label,
  onPress,
  disabled,
}: {
  icon: ComponentType<{ size?: number; className?: string }>;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      className="w-full"
      onPress={onPress}
      disabled={disabled}
      accessibilityState={{ disabled: !!disabled }}
    >
      <div
        className={`flex w-full flex-col items-center justify-center gap-1 rounded-md border border-border bg-elevated px-2 py-4 transition-colors duration-200 ease-out hover:bg-hover motion-reduce:transition-none ${disabled ? "opacity-40" : ""}`}
      >
        <Icon size={26} className="text-muted-foreground" />
        <span className="font-sans text-sm font-medium text-foreground">{label}</span>
      </div>
    </Pressable>
  );
}
