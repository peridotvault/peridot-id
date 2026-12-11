import {
  SegmentedControl,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { ComponentProps } from "react";
import { cn } from "../lib/cn";

/** Segmented control (tabs / view switch) on ui-sdk's segmented control: the
 *  checked item is the control's value, arrow keys move it, and a hidden radio
 *  keeps it in form order. One container treatment for every tab group so they
 *  never drift apart. */
export function Segmented({ className, ...props }: ComponentProps<typeof SegmentedControl>) {
  return (
    <SegmentedControl
      data-slot="segmented"
      className={cn(
        // Block-level, shrink-to-fit: an inline-flex control drops below the
        // line's baseline when it scrolls, which shifts the whole row.
        "flex w-fit max-w-full items-center gap-1 overflow-x-auto rounded-md border border-line bg-muted/40 p-1",
        className,
      )}
      {...props}
    />
  );
}

type SegmentedItemProps = ComponentProps<typeof SegmentedControlItem> & { value: string };

export function SegmentedItem({ className, ...props }: SegmentedItemProps) {
  return (
    <SegmentedControlItem
      data-slot="segmented-item"
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium transition-colors duration-150 active:scale-[0.98] focus-ring",
        "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
        "data-[checked]:bg-background data-[checked]:text-foreground data-[checked]:shadow-sm",
        // A checked item keeps its own fill while hovered.
        "data-[checked]:hover:bg-background",
        className,
      )}
      {...props}
    />
  );
}
