import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { getLocalizedErrorMessage } from "./errors";
import { CASH_DEAL_CANNOT_BE_REJECTED_MESSAGE, CASH_DEAL_NO_FINANCIER_STEP_MESSAGE } from "../convex/utils/cashDealApplication";

/** SCRUM-455: the two cash-deal refusal codes resolve to their Arabic and English dictionary entries, and the English equals the backend text. */
describe("SCRUM-455 cash-deal refusal codes", () => {
  it.each([
    ["CASH_DEAL_NO_FINANCIER_STEP", CASH_DEAL_NO_FINANCIER_STEP_MESSAGE],
    ["CASH_DEAL_CANNOT_BE_REJECTED", CASH_DEAL_CANNOT_BE_REJECTED_MESSAGE],
  ] as const)("%s resolves in ar and en, and EN equals the backend message", async (code, message) => {
    const { dictionaries } = await import("./i18n/dictionaries");
    const ar = (key: string) => (dictionaries.ar as Record<string, string>)[key] ?? key;
    const en = (key: string) => (dictionaries.en as Record<string, string>)[key] ?? key;
    const error = new ConvexError({ code, message: "server text" });
    const arEntry = (dictionaries.ar as Record<string, string>)[`ServerError_${code}`];
    const enEntry = (dictionaries.en as Record<string, string>)[`ServerError_${code}`];
    expect(arEntry).toMatch(/[؀-ۿ]/);
    expect(getLocalizedErrorMessage(error, ar)).toBe(arEntry);
    expect(getLocalizedErrorMessage(error, en)).toBe(enEntry);
    expect(enEntry).toBe(message);
    expect(arEntry).not.toBe(enEntry);
  });
});