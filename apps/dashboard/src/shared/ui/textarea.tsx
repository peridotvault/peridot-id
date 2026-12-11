import { Textarea as SdkTextarea } from "@ui-sdk/react/textarea";
import type { ComponentProps } from "react";
import { cn } from "../lib/cn";
import { inputClass } from "./input";

export function Textarea({ className, ...props }: ComponentProps<typeof SdkTextarea>) {
  return (
    <SdkTextarea
      data-slot="textarea"
      className={cn(inputClass, "h-auto min-h-20 py-2", className)}
      {...props}
    />
  );
}
