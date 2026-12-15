/**
 * SCRUM-1146: the screen accepts a draft's saved currency exactly as the server does at approval. The server
 * (convex/utils/manualJournalSnapshot.ts, savedCurrencyOf) refuses anything that is not already trimmed, upper-case and
 * supported as UNRECORDED; the screen's savedDraftCurrency must agree on every value, so the card never shows amounts or
 * offers Approve for a currency the server will refuse.
 */
import { describe, expect, test } from "vitest";
import { ConvexError } from "convex/values";
import { savedCurrencyOf } from "../../convex/utils/manualJournalSnapshot";
import { savedDraftCurrency } from "./manualJournalCurrency";
import { supportedCurrencyScale as serverScale } from "../../convex/utils/money";

const CASES: Array<string | undefined | null> = [
  "JOD", "USD", "EUR", "jod", "Jod", " USD", "USD ", " usd ", "XXX", "ABC", "", " ", "JO", "JODD", undefined, null,
];

function serverAccepts(currency: unknown): string | null {
  try {
    return savedCurrencyOf({ currency } as never);
  } catch (error) {
    if (error instanceof ConvexError) return null;
    throw error;
  }
}

describe("savedDraftCurrency equals the server's savedCurrencyOf", () => {
  for (const value of CASES) {
    test(`the screen and the server agree on ${JSON.stringify(value)}`, () => {
      const server = serverAccepts(value);
      const screen = savedDraftCurrency(value);
      expect(screen?.currency ?? null).toBe(server);
      if (screen) expect(screen.scale).toBe(serverScale(screen.currency));
    });
  }

  test("a non-string saved currency is refused", () => {
    expect(savedDraftCurrency(123)).toBeNull();
    expect(serverAccepts(123)).toBeNull();
  });
});
