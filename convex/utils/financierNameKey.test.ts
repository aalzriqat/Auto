import { describe, expect, test } from "vitest";
import { ConvexError } from "convex/values";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { financierNameKey } from "./financierNameKey";
import {
  MANUAL_FINANCE_LETTER_NOT_APPROVED_REFUSAL,
  MANUAL_FINANCE_QUOTATION_REFUSAL,
  MANUAL_FINANCIER_IS_CONFIGURED_COMPANY_REFUSAL,
} from "./manualFinanceRefusals";
import { dictionaries } from "../../lib/i18n/dictionaries";

describe("SCRUM-1067 financierNameKey", () => {
  test("case, punctuation and spacing do not make a new financier", () => {
    const key = financierNameKey("Al-Ameen Islamic Finance");
    expect(financierNameKey("  al ameen   ISLAMIC finance ")).toBe(key);
    expect(financierNameKey("Al.Ameen, Islamic-Finance")).toBe(key);
  });

  test("Arabic hamza, teh marbuta, alef maksura, harakat and tatweel fold together", () => {
    const key = financierNameKey("امانة الاسلامية للتمويل");
    expect(financierNameKey("أمانة الإسلامية للتمويل")).toBe(key);
    expect(financierNameKey("امـانَة الاسلاميّة للتمويل")).toBe(key);
    expect(financierNameKey("مصرى")).toBe(financierNameKey("مصري"));
    expect(financierNameKey("شركة")).toBe(financierNameKey("شركه"));
  });

  test("Arabic-Indic digits equal ASCII digits; different financiers stay different", () => {
    expect(financierNameKey("بنك ١٢٣")).toBe(financierNameKey("بنك 123"));
    expect(financierNameKey("Alpha Finance")).not.toBe(financierNameKey("Beta Finance"));
  });

  test("a name of only punctuation has an empty key", () => {
    expect(financierNameKey("--- ...")).toBe("");
  });

  test("each refusal message equals the English dictionary entry of its code", () => {
    for (const refusal of [
      MANUAL_FINANCE_QUOTATION_REFUSAL,
      MANUAL_FINANCE_LETTER_NOT_APPROVED_REFUSAL,
      MANUAL_FINANCIER_IS_CONFIGURED_COMPANY_REFUSAL,
    ]) {
      expect((dictionaries.en as Record<string, string>)[`ServerError_${refusal.code}`]).toBe(refusal.message);
      expect((dictionaries.ar as Record<string, string>)[`ServerError_${refusal.code}`]).toMatch(/[؀-ۿ]/);
    }
  });

  test("the refusals resolve to Arabic in ar and the server text in en", () => {
    const ar = (key: string) => (dictionaries.ar as Record<string, string>)[key] ?? key;
    const en = (key: string) => (dictionaries.en as Record<string, string>)[key] ?? key;
    for (const refusal of [
      MANUAL_FINANCE_QUOTATION_REFUSAL,
      MANUAL_FINANCE_LETTER_NOT_APPROVED_REFUSAL,
      MANUAL_FINANCIER_IS_CONFIGURED_COMPANY_REFUSAL,
    ]) {
      const error = new ConvexError({ code: refusal.code, message: refusal.message });
      const arText = getLocalizedErrorMessage(error, ar);
      expect(arText).toMatch(/[؀-ۿ]/);
      expect(arText).not.toBe(refusal.message);
      expect(getLocalizedErrorMessage(error, en)).toBe(refusal.message);
    }
  });
});
