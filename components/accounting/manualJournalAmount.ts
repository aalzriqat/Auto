/**
 * Exact conversion of a typed amount to integer minor units (SCRUM-1057 part 4, seat round 3).
 *
 * Money never goes through floating point here: the typed text is validated with a strict pattern, the integer part
 * and the fraction (padded to the currency scale) are concatenated, and the result is read as a BigInt, so
 * "90071992547409.90" is 9007199254740990 and "12.500000005" is refused instead of being rounded. No parseFloat,
 * Number(text), or Math.round touches an amount. (The usual practice of keeping money
 * in integer minor units and to parse decimal strings exactly, because binary floating point (IEEE 754) cannot represent most
 * decimal fractions; the server stays the authority on every money rule.)
 *
 * Accepted: an optional-fraction decimal (`^\d+(\.\d+)?$`) after trimming, with Arabic-Indic (U+0660-0669) and
 * Eastern Arabic-Indic (U+06F0-06F9) digits and the Arabic decimal separator (U+066B) read as ASCII. Refused as
 * INVALID: an empty integer part (".5"), a trailing dot ("5."), thousands separators (",", U+066C), signs,
 * exponents, inner spaces and any other character. Extra fraction digits are fine only when they are all zeros
 * ("12.500" at scale 2 is exactly 12.50); any other extra digit is PRECISION, never rounded.
 */
export type AmountRefusal = "EMPTY" | "INVALID" | "PRECISION" | "TOO_LARGE" | "NOT_POSITIVE";

export type AmountParse = { ok: true; minor: number } | { ok: false; reason: AmountRefusal };

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function toAscii(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x0660 && code <= 0x0669) out += String(code - 0x0660);
    else if (code >= 0x06f0 && code <= 0x06f9) out += String(code - 0x06f0);
    else if (code === 0x066b) out += ".";
    else out += ch;
  }
  return out;
}

export function parseAmountToMinor(input: string, scale: number): AmountParse {
  const text = toAscii(input.trim());
  if (text === "") return { ok: false, reason: "EMPTY" };
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, reason: "INVALID" };
  const [integerPart, fractionPart = ""] = text.split(".");
  const extra = fractionPart.slice(scale);
  if (/[1-9]/.test(extra)) return { ok: false, reason: "PRECISION" };
  const digits = `${integerPart}${fractionPart.slice(0, scale).padEnd(scale, "0")}`;
  const minor = BigInt(digits);
  if (minor === BigInt(0)) return { ok: false, reason: "NOT_POSITIVE" };
  if (minor > MAX_SAFE) return { ok: false, reason: "TOO_LARGE" };
  return { ok: true, minor: Number(minor) };
}

/** Exact sum of minor-unit amounts; a total no integer can carry exactly is refused. */
export function sumMinor(values: ReadonlyArray<number>): { ok: true; minor: number } | { ok: false; reason: "TOO_LARGE" } {
  let total = BigInt(0);
  for (const v of values) total += BigInt(v);
  if (total > MAX_SAFE) return { ok: false, reason: "TOO_LARGE" };
  return { ok: true, minor: Number(total) };
}

/** "1250" at scale 2 is "12.50"; the text is built from the integer's digits only, so it is exact. */
export function minorToDecimalString(minor: number, scale: number): string {
  const digits = BigInt(minor).toString().padStart(scale + 1, "0");
  if (scale === 0) return digits;
  return `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
}

/** True when this engine's Intl.NumberFormat reads a decimal string exactly (Intl.NumberFormat v3, ES2023). */
const INTL_READS_DECIMAL_STRINGS = (() => {
  try {
    const probe = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format("9007199254740993.01");
    return probe.replace(/,/g, "") === "9007199254740993.01";
  } catch {
    return false;
  }
})();

/**
 * An amount for display, built from the exact integer minor units. The decimal string is handed to
 * Intl.NumberFormat.prototype.format, which reads a string as an exact decimal (MDN: Intl.NumberFormat.format, "string
 * decimal" support in Intl.NumberFormat v3), never through a binary float. Where the engine does not support that
 * (probed once), the exact plain digits and the currency code are shown instead of a rounded grouped figure.
 */
export function formatMinorExact(minor: number, scale: number, currency: string, locale: string): string {
  const decimal = minorToDecimalString(minor, scale);
  if (!INTL_READS_DECIMAL_STRINGS) return `${decimal} ${currency}`;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: scale,
      maximumFractionDigits: scale,
    }).format(decimal as `${number}`);
  } catch {
    return `${decimal} ${currency}`;
  }
}