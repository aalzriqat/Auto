import { describe, expect, test } from "vitest";
import { ESTAR_RETIRED_NOT_DELETABLE_MESSAGE, ESTAR_RETIRED_NOT_REVERSIBLE_MESSAGE, ESTAR_RETIRED_STAYS_ARCHIVED_MESSAGE, EstarRetiredCode } from "../../convex/accounting/scrum1082EstarEvent";
import { ALL_EVENT_TYPES } from "../../convex/accounting/postingRules";
import { SOURCE_FAMILY_BY_EVENT_TYPE } from "../../convex/accounting/journalDisplay";
import { getDictionary } from "./dictionaries";

/** SCRUM-1082: the two refusals and the journal label read in both languages; the English equals what the backend throws. */
describe("SCRUM-1082 text in English and Arabic", () => {
  const en = getDictionary("en") as Record<string, string>;
  const ar = getDictionary("ar") as Record<string, string>;
  test.each([
    [EstarRetiredCode.NOT_REVERSIBLE, ESTAR_RETIRED_NOT_REVERSIBLE_MESSAGE],
    [EstarRetiredCode.STAYS_ARCHIVED, ESTAR_RETIRED_STAYS_ARCHIVED_MESSAGE],
    [EstarRetiredCode.NOT_DELETABLE, ESTAR_RETIRED_NOT_DELETABLE_MESSAGE],
  ])("%s has an English text equal to the thrown message and a different Arabic text", (code, message) => {
    expect(en[`ServerError_${code}`]).toBe(message);
    expect(ar[`ServerError_${code}`]).toMatch(/[\u0600-\u06FF]/);
    expect(ar[`ServerError_${code}`]).not.toBe(en[`ServerError_${code}`]);
  });
  test("the retirement event is a registered posting type with a journal label in both languages and an inventory category", () => {
    expect(ALL_EVENT_TYPES).toContain("OPENING_STOCK_DUPLICATE_RETIRED");
    expect(en.JournalEvent_OPENING_STOCK_DUPLICATE_RETIRED).toBeTruthy();
    expect(ar.JournalEvent_OPENING_STOCK_DUPLICATE_RETIRED).toMatch(/[\u0600-\u06FF]/);
    expect(SOURCE_FAMILY_BY_EVENT_TYPE.OPENING_STOCK_DUPLICATE_RETIRED).toBe("INVENTORY");
  });
});
