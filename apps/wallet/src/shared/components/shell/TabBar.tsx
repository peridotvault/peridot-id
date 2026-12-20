import type { ReactNode } from "react";
import { Pressable } from "../ui/Pressable";
import { Compass, Banknote, ChartLine, House } from "../icons";
import { ProfileMenu } from "./ProfileMenu";
import { ProfileAvatar } from "./ProfileButton";
import { useHeaderProfile } from "../../hooks/useHeaderProfile";
import { useAccountMenu } from "../../hooks/useAccountMenu";
import { useWideLayout } from "../../hooks/useWideLayout";
import { theme } from "../../styles/theme";
import { BrandTop } from "./BrandTop";

export type TabKey = "home" | "money" | "explore" | "insight" | "profile";

// Tab bar. Two shapes from one component, switched at the same breakpoint as
// the header (768): below it the tabs sit under the content, above it they dock
// left as a sidebar.
//   sidebar  — two-column desktop: brand on top, Profile tab at the bottom.
//   rail     — three-column desktop: same tabs and brand, no profile (InfoRail
//              carries it) and no border (the content rail already draws one).
//
// The Profile tab carries the same avatar + level chip the phone header used to.
// Styled with Tailwind (tokens in shared/styles/tokens.css @theme, same values as
// shared/theme.ts). flexDirection stays a style prop: inline beats any class.
export function TabBar({
  current,
  go,
  variant = "auto",
  refreshKey = "",
  onSwitched,
}: {
  current: TabKey;
  go: (s: TabKey) => void;
  variant?: "auto" | "rail";
  /** Remounts the profile read after an account switch (see useHeaderProfile). */
  refreshKey?: string;
  /** Account switched from the dock popover — the app re-bootstraps. */
  onSwitched: () => void;
}) {
  const wide = useWideLayout();
  const rail = variant === "rail";
  const profile = useHeaderProfile(refreshKey);
  const accountMenu = useAccountMenu(onSwitched);
  // Phone dock: press goes to Profile; pressing again (already there) opens the
  // same account popover the top bar used to carry.
  const goProfile = () => go("profile");
  const openProfile = () => (current === "profile" ? accountMenu.openMenu() : go("profile"));
  // The row itself is the button: the avatar is presentational here (the
  // interactive ProfileMenu would nest a second <button> inside the Tab).
  const profileTab = (
    <Tab
      side
      leading={
        <ProfileAvatar
          displayName={profile.displayName}
          avatarUrl={profile.avatarUrl}
          pid={profile.pid}
          level={profile.level}
        />
      }
      a11yLabel="Profile"
      active={current === "profile"}
      onPress={goProfile}
    />
  );

  if (rail || wide) {
    return (
      <nav
        aria-label="Primary"
        className="flex shrink-0 flex-col bg-background py-4"
        style={{ width: rail ? theme.layout.navWidth : theme.layout.sidebarWidth }}
      >
        <div className="px-4 pb-6">
          <BrandTop />
        </div>
        <Tab side icon={House} label="Home" active={current === "home"} onPress={() => go("home")} />
        <Tab side icon={Banknote} label="Money" active={current === "money"} onPress={() => go("money")} />
        <Tab side icon={Compass} label="Explore" active={current === "explore"} onPress={() => go("explore")} />
        <Tab side icon={ChartLine} label="Insight" active={current === "insight"} onPress={() => go("insight")} />
        {profileTab}
      </nav>
    );
  }

  // Floating dock. ONE layout parent wraps the two visual boxes (tabs, profile),
  // so their heights are equal by construction (same padding + h-12 child) while
  // the UI keeps them separate. Radius rule: inner = outer - padding (16 - 8 = 8).
  const BOX = "rounded-2xl border border-line bg-background/90 p-2 shadow-lg backdrop-blur";

  return (
    <div className="px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2">
      <div className="flex items-stretch gap-2">
        <div className={`${BOX} flex flex-1 items-center`}>
          <Tab icon={House} label="Home" active={current === "home"} onPress={() => go("home")} />
          <Tab icon={Banknote} label="Money" active={current === "money"} onPress={() => go("money")} />
          <Tab icon={Compass} label="Explore" active={current === "explore"} onPress={() => go("explore")} />
          <Tab icon={ChartLine} label="Insight" active={current === "insight"} onPress={() => go("insight")} />
        </div>
        <div className={`${BOX} flex shrink-0 items-center`}>
          <ProfileMenu {...profile} menu={accountMenu} onAvatarPress={openProfile} compact active={current === "profile"} />
        </div>
      </div>
    </div>
  );
}

function Tab({
  icon: Icon,
  leading,
  label,
  a11yLabel,
  active,
  onPress,
  side,
}: {
  icon?: typeof House;
  /** Replaces the icon with a custom leading node (the Profile avatar chip). */
  leading?: ReactNode;
  /** Omitted when the leading node already carries the meaning (avatar). */
  label?: string;
  a11yLabel?: string;
  active: boolean;
  onPress: () => void;
  side?: boolean;
}) {
  const tone = active ? "text-foreground" : "text-muted-foreground";
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={a11yLabel ?? label}
      accessibilityState={{ selected: active }}
      className={side ? "w-full text-left" : "flex-1"}
    >
      <div
        style={side ? { flexDirection: "row" } : undefined}
        className={
          side
            ? `flex w-full items-center gap-3 border-b border-line px-4 py-3 hover:bg-hover ${
                active ? "bg-card shadow-[inset_2px_0_0_var(--color-accent)]" : ""
              }`
            : `flex h-12 w-full flex-col items-center justify-center gap-0.5 rounded-lg p-1 ${active ? "bg-white/5" : ""}`
        }
      >
        {leading ?? (Icon ? <Icon size={20} className={side ? tone : `${tone} py-0.5`} /> : null)}
        {label && <span className={`font-sans font-medium ${side ? "text-sm" : "text-xs"} ${tone}`}>{label}</span>}
      </div>
    </Pressable>
  );
}
