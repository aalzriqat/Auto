import { describe, expect, it } from "vitest";
import { formatExactMinorAmount } from "./moneyDisplay";

// Pins the default ("natural") output of formatExactMinorAmount to the exact
// strings `main` produced before the optional `precision` argument was added
// (SCRUM-1141 dashboard redesign, PR 1034). Every existing caller omits the
// argument, so these must stay byte-identical. The function always formats
// with en-US Latin digits and takes no locale, so Arabic screens receive the
// same string.
describe("formatExactMinorAmount default output is unchanged", () => {
  const cases: Array<[number, string, string]> = [
    [0, "JOD", "0"],
    [1000, "JOD", "1"],
    [1500, "JOD", "1.500"],
    [1, "JOD", "0.001"],
    [-2500, "JOD", "-2.500"],
    [-1000, "JOD", "-1"],
    [316854, "JOD", "316.854"],
    [123456789012, "JOD", "123,456,789.012"],
    [Number.MAX_SAFE_INTEGER, "JOD", "9,007,199,254,740.991"],
    [1234, "USD", "12.34"],
    [1200, "USD", "12"],
    [500, "USD", "5"],
  ];

  it.each(cases)("%s %s -> %s", (minor, currency, expected) => {
    expect(formatExactMinorAmount(minor, currency)).toBe(expected);
    expect(formatExactMinorAmount(minor, currency, "natural")).toBe(expected);
  });

  it("refuses values that are not exact safe integers", () => {
    expect(formatExactMinorAmount(Number.NaN, "JOD")).toBe("—");
    expect(formatExactMinorAmount(undefined as unknown as number, "JOD")).toBe("—");
    expect(formatExactMinorAmount(1.5, "JOD")).toBe("—");
    expect(formatExactMinorAmount(Number.MAX_SAFE_INTEGER + 2, "JOD")).toBe("—");
  });

  it("refuses an unsupported currency instead of guessing a scale", () => {
    expect(formatExactMinorAmount(1000, "XXX")).toBe("—");
  });
});

describe("formatExactMinorAmount fixed precision never rounds", () => {
  it("pads whole amounts to the currency scale", () => {
    expect(formatExactMinorAmount(1000, "JOD", "fixed")).toBe("1.000");
    expect(formatExactMinorAmount(0, "JOD", "fixed")).toBe("0.000");
    expect(formatExactMinorAmount(-1000, "JOD", "fixed")).toBe("-1.000");
  });

  it("keeps every minor unit of a fractional amount", () => {
    expect(formatExactMinorAmount(316854, "JOD", "fixed")).toBe("316.854");
    expect(formatExactMinorAmount(1, "JOD", "fixed")).toBe("0.001");
    expect(formatExactMinorAmount(123456789012, "JOD", "fixed")).toBe("123,456,789.012");
  });
});

