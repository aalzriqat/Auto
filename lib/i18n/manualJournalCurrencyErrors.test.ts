import { describe, expect, test } from "vitest";
import {
  MANUAL_JOURNAL_CURRENCY_UNRECORDED_MESSAGE,
  ManualJournalCurrencyCode,
  ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE,
  manualJournalCurrencyChangedMessage,
  manualJournalCurrencyNotAsEnteredMessage,
} from "../../convex/utils/manualJournalSnapshot";
import { MANUAL_JOURNAL_MIXED_CURRENCY_MESSAGE } from "../../convex/utils/manualJournalValidation";
import { getDictionary } from "./dictionaries";
import { interpolate } from "./interpolate";

/** SCRUM-1142 test 23: each refusal reads in both languages and the English equals what the backend throws. */
describe("SCRUM-1142 manual journal currency refusals in English and Arabic", () => {
  const en = getDictionary("en") as Record<string, string>;
  const ar = getDictionary("ar") as Record<string, string>;
  const cases: Array<[string, string, Record<string, string>]> = [
    [ManualJournalCurrencyCode.CHANGED, manualJournalCurrencyChangedMessage("JOD", "USD"), { savedCurrency: "JOD", currentCurrency: "USD" }],
    [ManualJournalCurrencyCode.UNRECORDED, MANUAL_JOURNAL_CURRENCY_UNRECORDED_MESSAGE, {}],
    [ManualJournalCurrencyCode.NOT_AS_ENTERED, manualJournalCurrencyNotAsEnteredMessage("JOD", "USD"), { enteredCurrency: "JOD", currentCurrency: "USD" }],
    [ManualJournalCurrencyCode.ORG_LOCKED, ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE, {}],
    [ManualJournalCurrencyCode.MIXED, MANUAL_JOURNAL_MIXED_CURRENCY_MESSAGE, {}],
  ];

  test.each(cases)("%s: English equals the thrown text, Arabic is Arabic and different, no placeholder is left unfilled", (code, thrown, values) => {
    const key = `ServerError_${code}`;
    expect(interpolate(en[key], values)).toBe(thrown);
    expect(ar[key]).toMatch(/[؀-ۿ]/);
    expect(ar[key]).not.toBe(en[key]);
    expect(interpolate(ar[key], values)).not.toMatch(/\{\w+\}/);
  });

  test("the lock text does not send the owner to support", () => {
    expect(ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE).not.toMatch(/support/i);
    expect(ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE).toMatch(/reject/i);
  });

  test("the lock text no longer promises that approving the journal unlocks the currency (approval posts ledger rows, which lock it)", () => {
    expect(ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE).not.toMatch(/approved or rejected/i);
    expect(ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE).toMatch(/only rejecting/i);
  });
});
