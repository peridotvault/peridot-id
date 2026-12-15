import { useRef } from "react";
import { Popover } from "@peridotvault/pid-ui";
import { AccountMenu, type AccountMenuModel } from "./AccountMenu";
import { ProfileButton } from "./ProfileButton";
import { Pressable } from "../ui/Pressable";
import { ChevronDown } from "../icons";

// Profile corner: the avatar button (level chip included) plus its account
// popover. One component so the shell topbar, the desktop rail and the auth
// screens all open the same menu instead of three different treatments.
export function ProfileMenu({
  displayName,
  avatarUrl,
  pid,
  level,
  label,
  menu,
  onProfile,
  onAvatarPress,
  compact = false,
  active = false,
  variant = "avatar",
}: {
  displayName: string | null;
  avatarUrl: string | null;
  pid?: string | null;
  level: number | null;
  /** Accessibility label while the menu holds accounts (auth screens). */
  label?: string;
  menu: AccountMenuModel;
  /** Profile row in the menu; omit when the screen is the profile itself. */
  onProfile?: () => void;
  /** Overrides the avatar press (e.g. the tab bar: navigate first, menu on re-press). */
  onAvatarPress?: () => void;
  /** Bare avatar, no level chip (phone dock). */
  compact?: boolean;
  /** Dock variant: the avatar is the selected tab. */
  active?: boolean;
  /** "text" = the signed-out login page: no avatar to show, just the list. */
  variant?: "avatar" | "text";
}) {
  const anchor = useRef<HTMLDivElement>(null);

  return (
    <div ref={anchor} className="relative flex shrink-0">
      {variant === "text" ? (
        <Pressable
          onPress={menu.open ? menu.closeMenu : menu.openMenu}
          accessibilityLabel={label ?? "Accounts"}
        >
          <div className="flex items-center gap-1 rounded-md border border-border bg-elevated px-3 py-2 hover:bg-hover">
            <span className="font-sans text-sm text-foreground">{label ?? "Accounts"}</span>
            <ChevronDown
              size={14}
              aria-hidden
              className={`text-muted-foreground transition-transform ${menu.open ? "rotate-180" : ""}`}
            />
          </div>
        </Pressable>
      ) : (
        <ProfileButton
          displayName={displayName}
          avatarUrl={avatarUrl}
          pid={pid}
          level={level}
          label={label}
          compact={compact}
          active={active}
          onProfile={onAvatarPress ?? (menu.open ? menu.closeMenu : menu.openMenu)}
        />
      )}
      <Popover open={menu.open} onClose={menu.closeMenu} anchor={anchor} label="Accounts">
        <AccountMenu
          accounts={menu.accounts}
          busy={menu.busy}
          error={menu.error}
          allowedMethods={menu.allowedMethods}
          onSelect={menu.select}
          onAdd={menu.add}
          onProfile={onProfile}
        />
      </Popover>
    </div>
  );
}
