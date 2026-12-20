import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Check, ChevronDown } from "../icons";
import { cn } from "../../styles/cn";

/** ui-sdk Select wrapped in the wallet control skin (a handful of options). */
export function SelectField({
  id,
  value,
  onValueChange,
  items,
  ariaLabel,
  className,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  items: { value: string; label: string }[];
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <Select
      value={value}
      items={items}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className={cn(
          "flex h-12 shrink-0 items-center justify-between gap-2 rounded-md border border-border bg-elevated pl-3 pr-2.5 font-sans text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
      >
        <SelectValue />
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
      </SelectTrigger>
      <SelectContent className="z-50 max-h-72 overflow-auto rounded-md border border-border bg-popover p-1 text-foreground shadow-lg">
        {items.map((item) => (
          <SelectItem
            key={item.value}
            value={item.value}
            className="flex cursor-pointer items-center justify-between gap-2 rounded-sm px-3 py-2 font-sans text-sm outline-none data-highlighted:bg-hover"
          >
            {item.label}
            <SelectItemIndicator>
              <Check size={14} aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
