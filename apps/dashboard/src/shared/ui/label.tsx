import { Label as SdkLabel } from "@ui-sdk/react/label";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../lib/cn";

export function Label({ className, ...props }: ComponentPropsWithoutRef<"label">) {
  return <SdkLabel data-slot="label" className={cn("text-xs", className)} {...props} />;
}
