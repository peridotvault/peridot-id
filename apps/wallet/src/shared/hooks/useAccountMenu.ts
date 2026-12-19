import { useCallback, useEffect, useState } from "react";
import { loginMethodAllowed, type AccountView } from "@peridotvault/pid-types";
import { usePeridot } from "../app/AppContext";
import type { AccountMenuModel } from "../components/shell/AccountMenu";
import { play } from "../sfx/player";

/** Shell account popover: lists the identities in this browser and switches
 *  between them. `onSwitched` lets the shell re-bootstrap onto the new one.
 *  `allowedMethods` is the app's login-method set when the menu is shown for a
 *  third-party login: ineligible rows are disabled, never silently switched. */
export function useAccountMenu(
  onSwitched: () => void,
  allowedMethods?: readonly string[] | null,
  /** Signed-out login page: an account still marked active may only have an
   *  expired access cookie — switching re-issues it instead of being a no-op. */
  resumeActive = false,
): AccountMenuModel {
  const { peridot } = usePeridot();
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read the list up front: the signed-out login page only offers an Accounts
  // button when something is actually still signed in.
  const load = useCallback(() => {
    peridot.auth
      .accounts()
      .then((res) => setAccounts(Array.isArray(res) ? (res as AccountView[]) : []))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [peridot]);

  useEffect(() => {
    load();
  }, [load]);

  const openMenu = useCallback(() => {
    setError(null);
    setOpen(true);
    load();
  }, [load]);

  const closeMenu = useCallback(() => setOpen(false), []);

  const select = useCallback(
    async (pid: string) => {
      if (!resumeActive && accounts.some((a) => a.pid === pid && a.isActive)) {
        setOpen(false);
        return;
      }
      const account = accounts.find((a) => a.pid === pid);
      if (account && allowedMethods && !loginMethodAllowed(account.method, allowedMethods)) {
        setError("This account can't sign in to this app — use another account.");
        play("failed");
        return;
      }
      setBusy(true);
      setError(null);
      try {
        if (!(await peridot.auth.switchAccount(pid))) throw new Error("Couldn't switch account.");
        setOpen(false);
        play("account-switched");
        onSwitched();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        play("failed");
      } finally {
        setBusy(false);
      }
    },
    [peridot, accounts, allowedMethods, onSwitched, resumeActive],
  );

  return { open, accounts, busy, error, allowedMethods, openMenu, closeMenu, select: (pid) => void select(pid) };
}
