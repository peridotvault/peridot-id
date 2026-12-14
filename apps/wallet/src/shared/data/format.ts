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

const MONTH = new Intl.DateTimeFormat("en-US", { month: "long" });
const MONTH_YEAR = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });

/**
 * Feed split into calendar months, in the order the rows arrive (the feeds are
 * newest first). A month of the current year needs no year ("January"); a month
 * that has passed carries it ("January 2025"), so a long scroll never leaves the
 * reader guessing which year they are in.
 */
export function monthGroups<T extends { at: number }>(
  rows: T[],
  now = new Date(),
): { key: string; label: string; lines: T[] }[] {
  const year = now.getFullYear();
  const groups: { key: string; label: string; lines: T[] }[] = [];
  for (const row of rows) {
    const at = new Date(row.at);
    const key = `${at.getFullYear()}-${at.getMonth()}`;
    const last = groups[groups.length - 1];
    const group =
      last?.key === key ? last : { key, label: at.getFullYear() === year ? MONTH.format(at) : MONTH_YEAR.format(at), lines: [] };
    if (group !== last) groups.push(group);
    group.lines.push(row);
  }
  return groups;
}
