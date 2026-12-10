import { useSyncExternalStore } from "react";
import { subscribeUpdate, updateSnapshot, type UpdateState } from "../app/pwa";

/** Re-renders the update prompt when a new build starts waiting. */
export const useUpdateState = (): UpdateState => useSyncExternalStore(subscribeUpdate, updateSnapshot, () => "idle");
