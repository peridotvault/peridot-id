// Amount typing, shared by every numeric field: the string the user sees is
// grouped ("1,234,567.89") while the number behind it stays plain. Comma groups
// thousands, dot is the decimal separator — the design-system rule in AGENTS.md.

/** Group a typed amount. Extra characters dropped, one dot, `decimals` digits.
 *  `decimals: 0` keeps whole units only (IDR). */
export function formatAmountInput(raw: string, decimals = 2): string {
  const clean = raw.replace(/[^0-9.]/g, "");
  const dot = clean.indexOf(".");
  const whole = (dot === -1 ? clean : clean.slice(0, dot)).replace(/^0+(?=\d)/, "");
  const fraction = dot === -1 ? null : clean.slice(dot + 1).replace(/\./g, "").slice(0, decimals);
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (fraction === null) return grouped;
  if (decimals === 0) return grouped;
  return `${grouped || "0"}.${fraction}`;
}

/** The number behind a grouped field. Empty or garbage reads as 0. */
export function parseAmountInput(text: string): number {
  const n = Number(text.replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}
