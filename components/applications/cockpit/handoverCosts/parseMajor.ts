import { parseTypedAmount } from "@/lib/moneyDisplay";

/** Majors typed by the operator → minor units at the deal's scale, or null when not a positive amount. */
export function parseMajor(value: string, scale: number): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return parseTypedAmount(trimmed, scale).minor;
}
