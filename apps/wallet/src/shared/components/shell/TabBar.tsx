import { Pressable } from "../ui/Pressable";
import { Compass, Banknote, ChartLine, House } from "../icons";
import { ProfileMenu } from "./ProfileMenu";
import { useHeaderProfile } from "../../hooks/useHeaderProfile";
import { useAccountMenu } from "../../hooks/useAccountMenu";

export type TabKey = "home" | "money" | "explore" | "insight" | "profile";

// Tab bar. One shape everywhere: the floating bottom dock under the content,
// on phone, tablet and desktop alike (no sidebar, no rail).
//
// The Profile tab carries the avatar + level chip. Press goes to Profile;
// pressing again (already there) opens the account popover.
// Styled with Tailwind (tokens in shared/styles/tokens.css @theme, same values
// as shared/theme.ts). flexDirection stays a style prop: inline beats any class.
export function TabBar({
  current,
  go,
  refreshKey = "",
  onSwitched,
}: {
  current: TabKey;
  go: (s: TabKey) => void;
  /** Remounts the profile read after an account switch (see useHeaderProfile). */
  refreshKey?: string;
  /** Account switched from the dock popover — the app re-bootstraps. */
  onSwitched: () => void;
}) {
  const profile = useHeaderProfile(refreshKey);
  const accountMenu = useAccountMenu(onSwitched);
  const goProfile = () => go("profile");
  const openProfile = () => (current === "profile" ? accountMenu.openMenu() : go("profile"));

  // Floating dock. ONE layout parent wraps the two visual boxes (tabs, profile),
  // so their heights are equal by construction (same padding + h-12 child) while
  // the UI keeps them separate. Radius rule: inner = outer - padding (16 - 8 = 8).
  const BOX = "rounded-2xl border border-line bg-background/90 p-2 shadow-lg backdrop-blur";

  return (
    <div className="flex justify-center px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2">
      <div className="flex w-fit items-stretch gap-2">
        <div className={`${BOX} flex items-center`}>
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
  label,
  active,
  onPress,
}: {
  icon?: typeof House;
  /** Accessible name only — the dock is icon-only. */
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const tone = active ? "text-foreground" : "text-muted-foreground";
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      className="size-12 shrink-0"
    >
      <div
        className={`flex size-full items-center justify-center rounded-lg ${active ? "bg-white/5" : ""}`}
      >
        {Icon ? <Icon size={20} className={tone} /> : null}
      </div>
    </Pressable>
  );
}
