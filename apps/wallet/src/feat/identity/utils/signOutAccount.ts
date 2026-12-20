// Per-account sign-out from the Profile switcher. Shared by the switcher UI:
// a failed sign-out is surfaced as an error (never silently ignored) and the
// account list is reloaded only after a successful removal.
export async function signOutAccountFlow(
  pid: string,
  deps: {
    activePid: string | null | undefined;
    signOut: (pid: string) => Promise<boolean>;
    reloadAccounts: () => Promise<void>;
    onActiveSignOut: () => void;
  },
): Promise<void> {
  const ok = await deps.signOut(pid);
  if (!ok) throw new Error("Couldn't sign out that account. Try again.");
  if (pid === deps.activePid) {
    deps.onActiveSignOut();
    return;
  }
  await deps.reloadAccounts();
}
