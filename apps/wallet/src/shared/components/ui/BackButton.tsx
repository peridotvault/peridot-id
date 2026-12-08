import { ArrowLeft } from "../icons";
import { IconButton } from "./IconButton";

// The back affordance for pushed screens (PushHeader). One variant only: the
// floating arrow. A text back link is not part of the frame.
export function BackButton({ onPress, label = "Back" }: { onPress: () => void; label?: string }) {
  return <IconButton label={label} icon={<ArrowLeft size={18} className="text-foreground" />} onPress={onPress} />;
}
