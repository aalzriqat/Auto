/**
 * SCRUM-1146: ONE function decides which currency the journal form shows ("Journal currency: X", the totals) and which
 * currency the drift guard records for the amounts. A currency is shown only when the journal will really be saved in it.
 */
import { describe, expect, test } from "vitest";
import { displayedJournalCurrency, type JournalCurrencyResolution } from "./manualJournalCurrency";

describe("displayedJournalCurrency covers every resolution state", () => {
  test("a resolved journal shows its currency", () => {
    expect(displayedJournalCurrency({ ok: true, currency: "USD", scale: 2 })).toBe("USD");
    expect(displayedJournalCurrency({ ok: true, currency: "JOD", scale: 3 })).toBe("JOD");
  });

  test("a mix of currencies shows none", () => {
    expect(displayedJournalCurrency({ ok: false, reason: "MIXED_CURRENCY" })).toBeNull();
  });

  test("an unsupported currency shows none", () => {
    expect(displayedJournalCurrency({ ok: false, reason: "UNSUPPORTED_CURRENCY" })).toBeNull();
  });

  test("an unknown organization currency shows none", () => {
    expect(displayedJournalCurrency({ ok: false, reason: "ORG_CURRENCY_UNKNOWN" })).toBeNull();
  });

  test("every refusal reason of the resolution is covered by the function", () => {
    const reasons: Array<Extract<JournalCurrencyResolution, { ok: false }>["reason"]> = ["MIXED_CURRENCY", "UNSUPPORTED_CURRENCY", "ORG_CURRENCY_UNKNOWN"];
    for (const reason of reasons) expect(displayedJournalCurrency({ ok: false, reason })).toBeNull();
  });
});
