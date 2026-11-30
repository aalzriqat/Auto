/**
 * SCRUM-1054: the screen's parsing and argument shapes for moving an opening expense to prepaid. The accounts offered are
 * exactly the keys the backend accepts; money is parsed exactly; the request sends the same parsed values the preview
 * was asked for; and the monthly amounts shown for a pending request are the backend's own rule.
 */
import { expect, test } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { monthlyShares } from "@/convex/utils/openingExpenseCorrectionProof";
import { PREPAID_EXPENSE_KEYS } from "@/convex/utils/openingPrepaidKeys";
import { plannedMonthlyMinor } from "@/lib/openingExpensePrepaid";
import { EXPENSE_OPTIONS, parseDraft, parseTermMonths, previewArgs, previewConfirms, requestArgs, type ExpensePrepaidPreview } from "./expensePrepaidEntry";

const orgId = "dealer" as Id<"organizations">;
const cameras = { title: "  Cameras  ", amount: "218.200", expenseSystemKey: "GENERAL_EXPENSE", term: "6" };

test("offers exactly the expense accounts the backend accepts", () => {
  expect(new Set(EXPENSE_OPTIONS.map(([key]) => key))).toEqual(new Set(PREPAID_EXPENSE_KEYS));
});

test("the request is the trimmed title and the exact integer figures, the same ones the preview is asked for", () => {
  const parsed = parseDraft(cameras, "JOD");
  expect(requestArgs(orgId, parsed)).toEqual({ orgId, title: "Cameras", amountMinor: 218_200, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 });
  expect(previewArgs(orgId, parsed)).toEqual({ orgId, amountMinor: 218_200, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 });
});

test("Arabic digits and the Arabic decimal mark parse to the same integers", () => {
  const parsed = parseDraft({ title: "مدفأة وغاز", amount: "١٨٢٫٥٠٠", expenseSystemKey: "GENERAL_EXPENSE", term: "٦" }, "JOD");
  expect(requestArgs(orgId, parsed)).toEqual({ orgId, title: "مدفأة وغاز", amountMinor: 182_500, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6 });
});

test.each([
  ["no title", { ...cameras, title: "   " }, true],
  ["too many decimals", { ...cameras, amount: "218.2001" }, false],
  ["zero amount", { ...cameras, amount: "0" }, false],
  ["term 0", { ...cameras, term: "0" }, false],
  ["term 61", { ...cameras, term: "61" }, false],
  ["fractional term", { ...cameras, term: "6.5" }, false],
  ["an account the backend refuses", { ...cameras, expenseSystemKey: "COST_OF_SALES" }, false],
])("nothing is sent with %s", (_name, draft, previewable) => {
  const parsed = parseDraft(draft, "JOD");
  expect(requestArgs(orgId, parsed)).toBeNull();
  expect(previewArgs(orgId, parsed) !== null).toBe(previewable);
});

test("term parsing accepts whole months only", () => {
  expect(parseTermMonths(" 12 ")).toBe(12);
  expect(parseTermMonths("06")).toBeNull();
  expect(parseTermMonths("-1")).toBeNull();
  expect(parseTermMonths("")).toBeNull();
});

const preview = (debit: number, months: number): ExpensePrepaidPreview => ({
  available: true, blockedReason: null, openingDate: Date.UTC(2026, 10, 16), startYearMonth: "2026-11", expenseAccountCode: "6900",
  openingDebitMinor: 1_000_000, approvedMinor: 0, remainingCeilingMinor: 1_000_000,
  journalLines: [{ accountCode: "1450", debitMinor: debit, creditMinor: 0 }, { accountCode: "6900", debitMinor: 0, creditMinor: debit }],
  monthlyAmountsMinor: Array.from({ length: months }, () => 1),
});

test("the preview confirms a request only when its journal is for the amount sent and it has every month", () => {
  const args = previewArgs(orgId, parseDraft(cameras, "JOD"));
  expect(previewConfirms(preview(218_200, 6), args)).toBe(true);
  expect(previewConfirms(preview(218_000, 6), args)).toBe(false);
  expect(previewConfirms(preview(218_200, 5), args)).toBe(false);
  expect(previewConfirms({ ...preview(218_200, 6), available: false, blockedReason: "EXP_PREPAID_CEILING" }, args)).toBe(false);
  expect(previewConfirms(undefined, args)).toBe(false);
});

test("the monthly amounts for a pending request are the backend's rule, adding up to the amount", () => {
  expect(plannedMonthlyMinor(218_200, 6)).toEqual([36_366, 36_366, 36_367, 36_367, 36_367, 36_367]);
  expect(plannedMonthlyMinor(182_500, 6)).toEqual(monthlyShares(182_500, 6));
  expect(plannedMonthlyMinor(182_500, 6).reduce((sum, minor) => sum + minor, 0)).toBe(182_500);
  expect(plannedMonthlyMinor(0, 6)).toEqual([]);
  expect(plannedMonthlyMinor(182_500, 61)).toEqual([]);
});
