import { useSyncExternalStore } from "react";
import { installState, subscribeInstall, type InstallState } from "../app/pwa";

/** Tracks the deferred install prompt so the landing CTA can offer "Install app". */
export const useInstallState = (): InstallState =>
  useSyncExternalStore(subscribeInstall, installState, () => "unavailable");
