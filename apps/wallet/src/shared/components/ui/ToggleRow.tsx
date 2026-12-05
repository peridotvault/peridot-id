import { useState } from "react";
import { Pressable } from "./Pressable";
import { RowTile } from "./ListRow";
import { Check } from "../icons";

// On/off setting row: icon, label, hint, and a switch at the right edge. One
// control primitive so Settings and the Chains page can't drift apart.
// The switch is optimistic: it reflects the store immediately on press — never
// a "…"/disabled state (data hooks reload in the background, signing stays
// blocked by the network-transition window).
export function ToggleRow({
  icon: Icon,
  logoUrl,
  label,
  hint,
  on,
  testnet,
  onPress,
  className = "px-6",
}: {
  icon: typeof Check;
  /** Registry chain logo — falls back to the icon when absent or broken. */
  logoUrl?: string | null;
  label: string;
  hint: string;
  on: boolean;
  testnet?: boolean;
  onPress: () => void;
  className?: string;
}) {
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <Pressable
      onPress={onPress}
      className="w-full"
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel={testnet ? `${label} (testnet)` : label}
    >
      <div className={`flex w-full items-center justify-between gap-3 py-3 hover:bg-hover ${className}`}>
        <RowTile>
          {logoUrl && !logoFailed ? (
            <img
              src={logoUrl}
              alt=""
              className="h-6 w-6 rounded-sm object-contain"
              onError={() => setLogoFailed(true)}
            />
          ) : (
            <Icon size={18} className="text-foreground" />
          )}
        </RowTile>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-sans text-base font-medium text-foreground">{label}</span>
          <span className="font-sans text-xs text-muted-foreground">{hint}</span>
        </div>
        {testnet && <span className="font-sans text-xs font-bold tracking-[1px] text-muted-foreground">TESTNET</span>}
        <div className={`flex h-5 w-10 shrink-0 items-center rounded-sm border p-[2px] ${on ? "justify-end border-accent bg-accent" : "justify-start border-border bg-elevated"}`}>
          <span aria-hidden className={`h-full w-3.5 shrink-0 rounded-sm ${on ? "bg-background" : "bg-muted-foreground"}`} />
        </div>
      </div>
    </Pressable>
  );
}
