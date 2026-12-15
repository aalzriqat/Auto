/**
 * SCRUM-1057 part 4, seat round 3 (finding 1, HIGH): a typed amount becomes integer minor units by exact string
 * arithmetic, never through floating point. Pinned inputs are the seat's repros.
 */
import { describe, expect, test } from "vitest";
import { formatMinorExact, minorToDecimalString, parseAmountToMinor, sumMinor } from "./manualJournalAmount";
import { resolveJournalCurrency } from "./manualJournalCurrency";

const ok = (minor: number) => ({ ok: true, minor });
const refused = (reason: string) => ({ ok: false, reason });

describe("parseAmountToMinor", () => {
  test("the seat's float repros are exact", () => {
    expect(parseAmountToMinor("90071992547409.90", 2)).toEqual(ok(9007199254740990));
    expect(parseAmountToMinor("10000000000.03", 2)).toEqual(ok(1000000000003));
    expect(parseAmountToMinor("12.500000005", 2)).toEqual(refused("PRECISION"));
    expect(parseAmountToMinor("20000000.001", 3)).toEqual(ok(20000000001));
  });

  test("scale 3, 2 and 0", () => {
    expect(parseAmountToMinor("12.5", 3)).toEqual(ok(12500));
    expect(parseAmountToMinor("12.345", 3)).toEqual(ok(12345));
    expect(parseAmountToMinor("12.50", 2)).toEqual(ok(1250));
    expect(parseAmountToMinor("7", 2)).toEqual(ok(700));
    expect(parseAmountToMinor("1500", 0)).toEqual(ok(1500));
    expect(parseAmountToMinor("1500.5", 0)).toEqual(refused("PRECISION"));
  });

  test("0.1 + 0.2 style values have no float error", () => {
    expect(parseAmountToMinor("0.29", 2)).toEqual(ok(29));
    expect(parseAmountToMinor("1.005", 3)).toEqual(ok(1005));
    expect(parseAmountToMinor("0.07", 2)).toEqual(ok(7));
  });

  test("leading zeros are fine; zero and empty are not an amount", () => {
    expect(parseAmountToMinor("007.50", 2)).toEqual(ok(750));
    expect(parseAmountToMinor("0", 2)).toEqual(refused("NOT_POSITIVE"));
    expect(parseAmountToMinor("0.00", 2)).toEqual(refused("NOT_POSITIVE"));
    expect(parseAmountToMinor("", 2)).toEqual(refused("EMPTY"));
    expect(parseAmountToMinor("   ", 2)).toEqual(refused("EMPTY"));
  });

  test("extra fraction digits that are all zero are the same exact value; any other digit is refused", () => {
    expect(parseAmountToMinor("12.500", 2)).toEqual(ok(1250));
    expect(parseAmountToMinor("12.501", 2)).toEqual(refused("PRECISION"));
  });

  test("surrounding spaces are trimmed", () => {
    expect(parseAmountToMinor("  12.50 ", 2)).toEqual(ok(1250));
  });

  test("leading or trailing dot, commas, signs, exponents, spaces inside and text are refused", () => {
    for (const bad of [".5", "5.", ".", "1,000.00", "1,5", "-5", "+5", "1e3", "1 000", "12.5.0", "abc", "1_0", "0x10", "Infinity", "NaN"]) {
      expect(parseAmountToMinor(bad, 2), bad).toEqual(refused("INVALID"));
    }
  });

  test("Arabic-Indic and Eastern Arabic-Indic digits and the Arabic decimal separator are read as ASCII", () => {
    expect(parseAmountToMinor("١٢٫٥٠", 2)).toEqual(ok(1250));
    expect(parseAmountToMinor("۱۲.۵۰", 2)).toEqual(ok(1250));
    expect(parseAmountToMinor("١٢٫٣٤٥", 3)).toEqual(ok(12345));
    // The Arabic thousands separator is not accepted, like the comma.
    expect(parseAmountToMinor("١٬٠٠٠", 2)).toEqual(refused("INVALID"));
  });

  test("the safe-integer boundary", () => {
    expect(parseAmountToMinor("90071992547409.91", 2)).toEqual(ok(9007199254740991));
    expect(parseAmountToMinor("90071992547409.92", 2)).toEqual(refused("TOO_LARGE"));
    expect(parseAmountToMinor("9007199254740991", 0)).toEqual(ok(9007199254740991));
    expect(parseAmountToMinor("9007199254740992", 0)).toEqual(refused("TOO_LARGE"));
    expect(parseAmountToMinor("9007199254740.991", 3)).toEqual(ok(9007199254740991));
    expect(parseAmountToMinor("99999999999999999999", 3)).toEqual(refused("TOO_LARGE"));
  });
});

describe("sumMinor", () => {
  test("adds exactly and refuses a total above the safe-integer limit", () => {
    expect(sumMinor([1250, 3])).toEqual({ ok: true, minor: 1253 });
    expect(sumMinor([])).toEqual({ ok: true, minor: 0 });
    expect(sumMinor([9007199254740991, 1])).toEqual({ ok: false, reason: "TOO_LARGE" });
  });
});

describe("exact display", () => {
  test("the decimal text is built from the integer digits", () => {
    expect(minorToDecimalString(1250, 2)).toBe("12.50");
    expect(minorToDecimalString(5, 3)).toBe("0.005");
    expect(minorToDecimalString(1500, 0)).toBe("1500");
    expect(minorToDecimalString(9007199254740991, 2)).toBe("90071992547409.91");
  });

  test("a figure near the safe-integer limit keeps its last digits", () => {
    expect(formatMinorExact(9007199254740991, 2, "USD", "en-US")).toContain("90,071,992,547,409.91");
    expect(formatMinorExact(20000000003, 3, "JOD", "en-US")).toContain("20,000,000.003");
  });
});

describe("the journal currency is never guessed", () => {
  const none = { lines: [{ accountId: "a" }], accountsById: new Map([["a", {}]]), banksById: new Map() };
  test("no restriction and no known organization currency is a refusal", () => {
    expect(resolveJournalCurrency({ ...none, orgCurrency: null })).toEqual({ ok: false, reason: "ORG_CURRENCY_UNKNOWN" });
  });
  test("a restriction decides without the organization currency; otherwise the organization currency does", () => {
    expect(resolveJournalCurrency({ ...none, accountsById: new Map([["a", { currencyRestriction: "USD" }]]), orgCurrency: null })).toMatchObject({ ok: true, currency: "USD" });
    expect(resolveJournalCurrency({ ...none, orgCurrency: "USD" })).toMatchObject({ ok: true, currency: "USD", scale: 2 });
  });
});