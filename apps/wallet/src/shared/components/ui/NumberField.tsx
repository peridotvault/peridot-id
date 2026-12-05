import { TextField, type TextFieldProps } from "./TextField";
import { formatAmountInput } from "../../data/numberInput";

/**
 * Amount input for humans: what you type reads as `1,234,567.89` (comma
 * groups, dot decimals). Pair it with `parseAmountInput(value)` for the number.
 * Every numeric field in the wallet uses this instead of a raw `TextField`
 * (design-system rule, AGENTS.md → "Number inputs").
 */
export function NumberField({
  value,
  onChangeText,
  decimals = 2,
  placeholder = "0",
  ...rest
}: TextFieldProps & { decimals?: number }) {
  return (
    <TextField
      {...rest}
      value={formatAmountInput(String(value ?? ""), decimals)}
      onChangeText={(text) => onChangeText?.(formatAmountInput(text, decimals))}
      keyboardType="decimal-pad"
      placeholder={placeholder}
    />
  );
}
