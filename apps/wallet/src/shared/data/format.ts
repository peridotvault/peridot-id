// Shared date formatting for feed rows. Used by chain + fiat rows (rule 5:
// needed by 2+ feats, so it lives in shared/, not in either feat).
export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// Feed rows collapse to the day only ("Jan 12, 2026"); the detail drawer carries
// the time ("Jan 12, 2026 at 5:38 pm"). Fixed en-US so the two read the same on
// every device, and so the separator is the app's "at", not a locale comma.
const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

export function fmtDay(at: number): string {
  return dayFormat.format(new Date(at));
}

export function fmtDayTime(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase();
  return `${dayFormat.format(date)} at ${time}`;
}
