import { cva, type VariantProps } from "class-variance-authority";
import { Button as SdkButton } from "@ui-sdk/react/button";
import type { ComponentProps } from "react";
import { cn } from "../../styles/cn";

// The wallet's button skin as a cva table, on ui-sdk's Button (native <button>
// with pending/press handling, aria-busy for slow actions). Only `outline` is
// framed; `primary` is the ink fill; nothing is green.
// Press and disabled states stay opaque — opacity would let the page (and the
// login backdrop) show through the button surface. No transition on hover: the
// login page animates a full-screen WebGL canvas, so every animated frame of a
// colour fade repaints on top of it and the hover reads as lag.
export const buttonVariants = cva(
  "flex flex-col rounded-md border active:scale-[0.98] disabled:pointer-events-none disabled:cursor-default disabled:active:scale-100",
  {
    variants: {
      variant: {
        // The landing page's button table: only the primary action is filled
        // (ink), everything else is an outline that tints on hover.
        outline:
          "border-border bg-transparent text-foreground hover:bg-hover disabled:border-line disabled:text-muted-foreground",
        primary:
          "border-transparent bg-primary text-primary-foreground hover:bg-primary/80 disabled:border-line disabled:bg-muted disabled:text-muted-foreground",
        danger:
          "border-transparent bg-danger/10 text-danger hover:bg-danger/20 disabled:bg-transparent disabled:text-muted-foreground",
      },
      align: {
        // Every button is the same 52px row, icon or not (login page columns).
        center: "min-h-13 items-center justify-center px-5",
        left: "min-h-13 items-stretch justify-center px-5",
      },
    },
    defaultVariants: { variant: "outline", align: "center" },
  },
);

export type ButtonProps = ComponentProps<typeof SdkButton> &
  VariantProps<typeof buttonVariants> & {
    /** UI sound override: dismiss actions must not sound like a plain press. */
    sfx?: "close" | "scrim" | "action";
  };

export function Button({ className, variant, align, sfx, ...props }: ButtonProps) {
  return (
    <SdkButton
      {...props}
      data-variant={variant ?? "outline"}
      data-align={align ?? "center"}
      data-sfx={sfx}
      className={cn(buttonVariants({ variant, align }), className)}
    />
  );
}
