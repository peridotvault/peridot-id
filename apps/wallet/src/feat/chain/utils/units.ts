// Human amount → chain base units. The grouped field (`NumberField`) hands
// back "1,234.5", the chain wants an integer string; parseAmountInput's Number
// would lose precision on 18-decimal tokens, so this stays on BigInt.

/** "1,234.5" + 6 → "1234500000". Throws on empty/garbage input. */
export function fromUnits(text: string, decimals: number): string {
  const clean = text.replace(/,/g, "").trim();
  const match = /^(\d*)(?:\.(\d*))?$/.exec(clean);
  if (!match || (!match[1] && !match[2])) throw new Error("Enter an amount");
  const whole = match[1] || "0";
  const fraction = (match[2] ?? "").slice(0, decimals).padEnd(decimals, "0");
  return (BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction || "0")).toString();
}
