import { Pressable } from "../ui/Pressable";

/** Level chip + avatar. Presentational — callers own the button and the click. */
export function ProfileAvatar({
  displayName,
  avatarUrl,
  level,
  compact = false,
  active = false,
}: {
  displayName: string | null;
  avatarUrl: string | null;
  level: number | null;
  /** Phone dock variant: bare avatar at the dock inner height. */
  compact?: boolean;
  /** Selected state when the chip stands alone (no container to tint). */
  active?: boolean;
}) {
  const initial = (displayName ?? "?").slice(0, 1).toUpperCase();
  // compact = the phone dock: the avatar itself is the button face, so it takes
  // the dock's inner height. Radius 16 (dock) - 8 (dock padding) = 8, clipped.
  return (
    <div
      className={
        compact
          ? `h-12 w-12 overflow-hidden rounded-lg border ${active ? "border-white/20" : "border-line"}`
          : "flex items-center gap-2 rounded-lg border border-line py-1 pr-1 pl-2"
      }
    >
      {!compact && level !== null && (
        <div className="flex min-w-6 items-center justify-center px-1">
          <span className="font-sans font-semibold leading-none text-foreground">{level}</span>
        </div>
      )}
      <div className={compact ? "h-full w-full" : "h-8 w-8 overflow-hidden rounded-md border border-line"}>
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center" aria-label="No profile photo">
            <span aria-hidden="true" className="font-sans text-base">
              {initial}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

// Profile affordance (shell chrome): level chip + avatar, opens Profile.
// Presentational — the caller owns the profile read.
export function ProfileButton({
  displayName,
  avatarUrl,
  level,
  label,
  compact = false,
  active = false,
  onProfile,
}: {
  displayName: string | null;
  avatarUrl: string | null;
  level: number | null;
  /** Overrides the default "Profile" accessible name (e.g. account menu). */
  label?: string;
  /** Bare avatar (phone dock) instead of the level chip. */
  compact?: boolean;
  /** Dock variant: the avatar is the selected tab. */
  active?: boolean;
  onProfile: () => void;
}) {
  return (
    <Pressable
      onPress={onProfile}
      accessibilityLabel={label ?? (level === null ? "Profile" : `Profile, level ${level}`)}
    >
      <ProfileAvatar displayName={displayName} avatarUrl={avatarUrl} level={level} compact={compact} active={active} />
    </Pressable>
  );
}
