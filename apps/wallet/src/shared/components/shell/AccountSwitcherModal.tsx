import { Pressable } from "../ui/Pressable";
import { ScrollArea } from "../ui/ScrollArea";
import type { AccountView } from "@peridotvault/pid-types";
import { Check, LogOut, Plus } from "../icons";
import { BottomSheet } from "../ui/BottomSheet";
import { Card } from "../ui/Card";
import { UIButton } from "../ui/UIButton";
import { Avatar } from "../ui/Avatar";

// Bottom-sheet account switcher: every identity signed into this browser, the
// active one checked, "Add Account" at the bottom. Selecting switches the active
// session; the app re-bootstraps onto the chosen identity.
export function AccountSwitcherModal({
  visible,
  accounts,
  busy,
  error,
  onClose,
  onSelect,
  onAdd,
  onSignOut,
}: {
  visible: boolean;
  accounts: AccountView[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSelect: (pid: string) => void;
  onAdd: () => void;
  /** Omit to hide the per-account sign-out affordance (e.g. login picker). */
  onSignOut?: (pid: string) => void;
}) {
  return (
    <BottomSheet
      visible={visible}
      title="Switch Account"
      onClose={onClose}
      closeDisabled={busy}
      scrimLabel="Close account switcher"
    >
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      <ScrollArea className="grow-0">
        <div className="flex flex-col gap-2 py-1">
          {accounts.map((a) => (
            // Sign-out is a SIBLING of the row button, never nested inside it:
            // nested <button>s are invalid and the click would bubble into
            // onSelect (switching accounts while signing one out).
            <div key={a.pid} className="flex w-full items-center gap-1">
              <Pressable
                className="min-w-0 flex-1 text-left"
                onPress={() => onSelect(a.pid)}
                disabled={busy || a.isActive}
                accessibilityLabel={`Switch to ${a.pid}`}
              >
                <Card className="flex flex-row w-full items-center gap-3 p-3">
                  <Avatar src={a.avatarUrl} seed={a.pid} size={36} className="h-9 w-9 shrink-0 rounded-md border border-border" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="whitespace-nowrap overflow-hidden text-ellipsis font-sans text-base font-medium text-foreground" title={a.displayName ?? a.pid}>
                      {a.displayName ?? a.pid}
                    </span>
                    <span className="whitespace-nowrap overflow-hidden text-ellipsis font-sans text-xs text-muted-foreground" title={a.pid}>
                      {a.pid}
                    </span>
                  </div>
                  {a.isActive && <Check size={18} className="text-foreground" />}
                </Card>
              </Pressable>
              {!a.isActive && onSignOut ? (
                <Pressable
                  onPress={() => onSignOut(a.pid)}
                  disabled={busy}
                  accessibilityLabel={`Sign out ${a.pid}`}
                >
                  <div className="flex flex-col p-2">
                    <LogOut size={16} className="text-muted-foreground" />
                  </div>
                </Pressable>
              ) : null}
            </div>
          ))}
          {accounts.length === 0 && <p className="text-xs text-muted-foreground">No accounts signed in.</p>}
        </div>
      </ScrollArea>

      <UIButton
        title="Add Account"
        onPress={onAdd}
        disabled={busy}
        variant="primary"
        icon={<Plus size={16} className="text-foreground" />}
      />
    </BottomSheet>
  );
}
