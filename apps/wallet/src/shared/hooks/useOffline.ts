import { useSyncExternalStore } from "react";
import { isOffline, subscribeOffline } from "../app/offline";

/** Re-renders when the browser goes online/offline. */
export const useOffline = (): boolean => useSyncExternalStore(subscribeOffline, isOffline, () => false);
