import { ArrowLeft } from "../icons";
import { IconButton } from "./IconButton";

// The back affordance for pushed screens (PushHeader). One variant only: the
// floating arrow. A text back link is not part of the frame.
export function BackButton({
  onPress,
  label = "Back",
  size = "md",
}: {
  onPress: () => void;
  label?: string;
  /** `sm` matches a sheet header's 32px close button. */
  size?: "md" | "sm";
}) {
  return (
    <IconButton
      label={label}
      size={size}
      variant={size === "sm" ? "ghost" : "filled"}
      icon={<ArrowLeft size={18} className="text-foreground" />}
      onPress={onPress}
    />
  );
}
