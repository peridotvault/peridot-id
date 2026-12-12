import { BottomSheet } from "../ui/BottomSheet";
import { UIButton } from "../ui/UIButton";
import { useUpdateState } from "../../hooks/useUpdateState";
import { applyUpdate, dismissUpdate } from "../../app/pwa";

/**
 * "A new version is ready" — the installed app is long-lived, so this is the
 * one place a reload is asked for instead of happening behind the user.
 */
export function UpdatePrompt() {
  const state = useUpdateState();
  if (state === "idle") return null;
  const applying = state === "applying";
  return (
    <BottomSheet
      visible
      center
      title={applying ? "Updating PeridotID" : "Update available"}
      onClose={dismissUpdate}
      closeDisabled={applying}
    >
      <span className="font-sans text-sm leading-5 text-muted-foreground">
        {applying
          ? "Applying the new version. The app reloads by itself."
          : "A newer version is downloaded and ready. Updating reloads the app."}
      </span>
      <div
        className="update-bar mt-1 h-1 w-full overflow-hidden rounded-sm bg-elevated"
        role="progressbar"
        aria-label="Update progress"
      />
      <UIButton
        title={applying ? "Updating…" : "Update now"}
        variant="primary"
        disabled={applying}
        onPress={applyUpdate}
      />
      <UIButton title="Later" disabled={applying} onPress={dismissUpdate} sfx="close" />
    </BottomSheet>
  );
}
