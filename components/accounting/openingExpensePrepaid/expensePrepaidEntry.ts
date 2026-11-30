import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EXPENSE_PREPAID_TERM_MAX, PREPAID_EXPENSE_KEYS, validExpensePrepaidFigures } from "@/lib/openingExpensePrepaid";
import { OPENING_PREPAID_EXPENSE_OPTIONS } from "../setup/openingAllocationForm";
import { parseKnownCurrencyMinor } from "../setup/openingMoneyInput";

/**
 * SCRUM-1054: the one place the screen meets the shape of a request to move an opening expense to prepaid. The typed text
 * is parsed to exact integers here (money with the opening entry's own parser, never through a float), and the preview
 * and the request are built here from those integers, so what the preview was asked for, what is shown and what is sent
 * are the same values. The backend validates everything again.
 */
export type ExpensePrepaidStatus = FunctionReturnType<typeof api.openingExpenseToPrepaid.correctionStatus>;
export type ExpensePrepaidView = ExpensePrepaidStatus["approved"][number];
export type ExpensePrepaidPreview = FunctionReturnType<typeof api.openingExpenseToPrepaid.previewCorrection>;
type RequestArgs = FunctionArgs<typeof api.openingExpenseToPrepaid.requestCorrection>;
type PreviewArgs = FunctionArgs<typeof api.openingExpenseToPrepaid.previewCorrection>;

/** The expense accounts the backend accepts, with their existing labels; the owner's two items sit in general expense. */
export const EXPENSE_OPTIONS: ReadonlyArray<readonly [key: string, labelKey: string]> =
  OPENING_PREPAID_EXPENSE_OPTIONS.filter(([key]) => PREPAID_EXPENSE_KEYS.has(key));
export const DEFAULT_EXPENSE_KEY = "GENERAL_EXPENSE";
export { EXPENSE_PREPAID_TERM_MAX };

/** The label key of an expense account, or null when the key is not one the screen knows. */
export function expenseLabelKey(key: string | null | undefined): string | null {
  return EXPENSE_OPTIONS.find(([option]) => option === key)?.[1] ?? null;
}

export type DraftText = { title: string; amount: string; expenseSystemKey: string; term: string };
/** What the person typed, parsed. A null figure is text that is not a valid value. */
export type ParsedDraft = { title: string; amountMinor: number | null; expenseSystemKey: string; termMonths: number | null };

const DIGIT_SETS = ["٠١٢٣٤٥٦٧٨٩", "۰۱۲۳۴۵۶۷۸۹"];

/** A whole number of months typed in Western or Arabic digits, or null. The backend still requires 1 to 60. */
export function parseTermMonths(text: string): number | null {
  const normalized = text.trim().replace(/[٠-٩۰-۹]/g, (digit) => {
    for (const set of DIGIT_SETS) {
      const index = set.indexOf(digit);
      if (index >= 0) return String(index);
    }
    return digit;
  });
  if (!/^[1-9]\d{0,2}$/.test(normalized)) return null;
  return Number(normalized);
}

export function parseDraft(draft: DraftText, currency: string): ParsedDraft {
  return {
    title: draft.title.trim(),
    amountMinor: parseKnownCurrencyMinor(draft.amount, currency),
    expenseSystemKey: draft.expenseSystemKey,
    termMonths: parseTermMonths(draft.term),
  };
}

type ValidDraft = { title: string; amountMinor: number; expenseSystemKey: string; termMonths: number };

function validDraft(parsed: ParsedDraft): ValidDraft | null {
  const { title, amountMinor, expenseSystemKey, termMonths } = parsed;
  if (amountMinor === null || termMonths === null || expenseLabelKey(expenseSystemKey) === null) return null;
  return validExpensePrepaidFigures(title, amountMinor, termMonths) ? { title, amountMinor, expenseSystemKey, termMonths } : null;
}

/** The preview to ask for: the figures alone (the title is not part of it), or null while they are not valid. */
export function previewArgs(orgId: Id<"organizations">, parsed: ParsedDraft): PreviewArgs | null {
  const { amountMinor, expenseSystemKey, termMonths } = parsed;
  if (amountMinor === null || termMonths === null || expenseLabelKey(expenseSystemKey) === null) return null;
  if (!validExpensePrepaidFigures("-", amountMinor, termMonths)) return null;
  return { orgId, amountMinor, expenseSystemKey, termMonths };
}

/** The request to send, or null while the title or a figure is not valid. Exactly the parsed values the preview used. */
export function requestArgs(orgId: Id<"organizations">, parsed: ParsedDraft): RequestArgs | null {
  const valid = validDraft(parsed);
  if (!valid) return null;
  return { orgId, title: valid.title, amountMinor: valid.amountMinor, expenseSystemKey: valid.expenseSystemKey, termMonths: valid.termMonths };
}

/**
 * Whether the preview on screen is the one for these figures and allows the request: the backend's journal debits and
 * credits exactly the amount that would be sent, and it has one month per month of the term.
 */
export function previewConfirms(preview: ExpensePrepaidPreview | null | undefined, args: PreviewArgs | null): boolean {
  if (!preview?.available || args === null) return false;
  const lines = preview.journalLines ?? [];
  const debit = lines.reduce((sum, line) => sum + (line?.debitMinor ?? 0), 0);
  const credit = lines.reduce((sum, line) => sum + (line?.creditMinor ?? 0), 0);
  const months = preview.monthlyAmountsMinor ?? [];
  return lines.length === 2 && debit === args.amountMinor && credit === args.amountMinor && months.length === args.termMonths;
}

