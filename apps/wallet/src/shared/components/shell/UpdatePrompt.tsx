import { Modal } from "../ui/Modal";
import { Card } from "../ui/Card";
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
    <Modal visible label="Update available" onRequestClose={applying ? undefined : dismissUpdate}>
      <div className="flex flex-col flex-1 items-center justify-center bg-black/70 p-6">
        <Card className="flex flex-col w-full max-w-[360px] gap-3 p-5">
          <span className="font-sans text-base font-semibold">
            {applying ? "Updating PeridotID" : "Update available"}
          </span>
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
        </Card>
      </div>
    </Modal>
  );
}
