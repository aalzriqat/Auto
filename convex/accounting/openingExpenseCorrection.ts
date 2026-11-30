import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { SYSTEM_KEYS, type SystemKey } from "../utils/defaultChart";
import { AppErrorCode, throwAppError } from "../utils/errors";
import { toYearMonth } from "../utils/expenseAmortization";
import { loadOpeningSourceIdentity } from "../utils/openingSourceIdentity";
import {
  activeSystemAccount, EXPENSE_PREPAID_EVENT, EXPENSE_PREPAID_READ_BOUND, EXPENSE_PREPAID_SOURCE, EXPENSE_PREPAID_VERSION, expensePrepaidKey,
  expensePrepaidPayload, validExpensePrepaidFigures,
} from "../utils/openingExpenseCorrectionProof";
import { PREPAID_EXPENSE_KEYS } from "../utils/openingPrepaidKeys";
import { openingJournalLines } from "../utils/openingVoidProof";
import { checkPostingAllowed } from "../utils/postingPeriod";
import type { RuleResult } from "./postingRules";

export { EXPENSE_PREPAID_EVENT, EXPENSE_PREPAID_SOURCE, EXPENSE_PREPAID_VERSION, expensePrepaidKey } from "../utils/openingExpenseCorrectionProof";

/**
 * SCRUM-1054 (ADR 2026-11-29): an amount two authorised people attest sits inside the posted opening entry's debit to one
 * expense account is moved to Prepaid Expenses (1450) by one posted journal per approved correction, dated at the opening
 * entry's accounting date. The attestation, not the system, carries that the item is inside the unitemised debit and that
 * its cover starts in the opening month; the system only bounds each account by what the opening journal's own lines debited it.
 */
export type ExpensePrepaidCode =
  | typeof AppErrorCode.EXP_PREPAID_FIGURES | typeof AppErrorCode.EXP_PREPAID_KEY | typeof AppErrorCode.EXP_PREPAID_CEILING
  | typeof AppErrorCode.EXP_PREPAID_AUTHORITY | typeof AppErrorCode.EXP_PREPAID_PENDING | typeof AppErrorCode.EXP_PREPAID_SECOND_PERSON
  | typeof AppErrorCode.EXP_PREPAID_FIGURES_CHANGED | typeof AppErrorCode.EXP_PREPAID_PERIOD | typeof AppErrorCode.EXP_PREPAID_NO_OPENING
  | typeof AppErrorCode.EXP_PREPAID_STATE | typeof AppErrorCode.EXP_PREPAID_NOT_REVERSIBLE | typeof AppErrorCode.EXP_PREPAID_UNAVAILABLE;

/** English text of every refusal; `ServerError_<code>` in lib/i18n/domains/openingExpensePrepaidErrors.ts carries the Arabic and must match. */
export const EXPENSE_PREPAID_MESSAGES: Record<ExpensePrepaidCode, string> = {
  EXP_PREPAID_FIGURES: "Enter a title, a whole positive amount and a term of 1 to 60 months.",
  EXP_PREPAID_KEY: "This expense account cannot be spread over months. Choose another account.",
  EXP_PREPAID_CEILING: "The amount is higher than what the opening entry debited to this expense account, less what was already moved. Review the figures. Nothing was posted.",
  EXP_PREPAID_AUTHORITY: "Finance management permission is required, and a support session cannot do this.",
  EXP_PREPAID_PENDING: "A request is already waiting for a decision.",
  EXP_PREPAID_SECOND_PERSON: "A different authorised user must approve this request.",
  EXP_PREPAID_FIGURES_CHANGED: "The figures changed since you reviewed them. Review the updated figures and try again. Nothing was posted.",
  EXP_PREPAID_PERIOD: "The accounting period of the opening entry is closed or not open. Nothing was posted.",
  EXP_PREPAID_NO_OPENING: "There is no current posted opening entry to correct. Nothing was posted.",
  EXP_PREPAID_STATE: "This request is no longer waiting for a decision.",
  EXP_PREPAID_NOT_REVERSIBLE: "This entry cannot be reversed here. Ask finance to review a correction.",
  EXP_PREPAID_UNAVAILABLE: "The request could not be completed. Please try again later.",
};

export function refuseExpensePrepaid(code: ExpensePrepaidCode): never {
  return throwAppError(code, EXPENSE_PREPAID_MESSAGES[code]);
}

export function ruleOpeningExpenseMovedToPrepaid(value: unknown): RuleResult {
  const parsed = expensePrepaidPayload.safeParse(value);
  if (!parsed.success || !PREPAID_EXPENSE_KEYS.has(parsed.data.expenseSystemKey)) throw new ConvexError("The correction could not be verified.");
  const memo = "Opening expense moved to prepaid expenses";
  return {
    lines: [
      { accountSystemKey: SYSTEM_KEYS.PREPAID_EXPENSES, debitMinor: parsed.data.amountMinor, creditMinor: 0, description: memo },
      { accountSystemKey: parsed.data.expenseSystemKey as SystemKey, debitMinor: 0, creditMinor: parsed.data.amountMinor, description: "Moved out of the expense in the opening entry" },
    ],
    memo,
    category: "ADJUSTMENT",
  };
}

type Reader = QueryCtx | MutationCtx;

/** What the stored opening entry, the chart and the live corrections say about a new or pending correction. Pure reads. */
export interface CorrectionBasis {
  draft: Doc<"openingBalanceDrafts">;
  openingDate: number;
  currency: string;
  startYearMonth: string;
  expenseAccount: Doc<"chartOfAccounts"> | null;
  openingDebitMinor: number;
  approvedMinor: number;
  remainingCeilingMinor: number;
  periodOpen: boolean;
  otherPending: boolean;
}

export type CorrectionBasisResult = { ok: true; basis: CorrectionBasis } | { ok: false; code: ExpensePrepaidCode };

/** The first thing that blocks a request or an approval, in the order the screen words them; null when none does. */
export function blockingCode(basis: CorrectionBasis, expenseSystemKey: string, amountMinor: number): ExpensePrepaidCode | null {
  if (!PREPAID_EXPENSE_KEYS.has(expenseSystemKey) || !basis.expenseAccount || basis.expenseAccount.type !== "EXPENSE") return AppErrorCode.EXP_PREPAID_KEY;
  if (!basis.periodOpen) return AppErrorCode.EXP_PREPAID_PERIOD;
  if (basis.otherPending) return AppErrorCode.EXP_PREPAID_PENDING;
  if (amountMinor > basis.remainingCeilingMinor) return AppErrorCode.EXP_PREPAID_CEILING;
  return null;
}

/**
 * Read the opening entry and prove it against its own journal, then derive the ceiling for one expense key and every
 * blocker. `selfId` is the request being decided, so it does not count as a second pending request. Fails closed: an
 * opening that cannot be proven, or a read that came back full, is "no current opening" or "unavailable", never a guess.
 */
export async function loadCorrectionBasis(ctx: Reader, orgId: Id<"organizations">, expenseSystemKey: string, selfId?: Id<"openingExpensePrepaidCorrections">): Promise<CorrectionBasisResult> {
  const source = await loadOpeningSourceIdentity(ctx, orgId);
  if (source.status !== "AVAILABLE" || source.parent.status !== "POSTED" || source.journal.reversedByJournalEntryId) {
    return { ok: false, code: AppErrorCode.EXP_PREPAID_NO_OPENING };
  }
  const { parent: draft, journal } = source;
  const lines = await openingJournalLines(ctx, draft, journal);
  if (!lines || !draft.currency) return { ok: false, code: AppErrorCode.EXP_PREPAID_NO_OPENING };
  const expenseAccount = PREPAID_EXPENSE_KEYS.has(expenseSystemKey) ? await activeSystemAccount(ctx, orgId, expenseSystemKey) : null;
  const openingDebitMinor = expenseAccount
    ? Math.max(lines.filter((line) => line.accountId === expenseAccount._id).reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0), 0)
    : 0;
  const [approved, pending] = await Promise.all((["APPROVED", "PENDING"] as const).map((status) => ctx.db.query("openingExpensePrepaidCorrections")
    .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status)).take(EXPENSE_PREPAID_READ_BOUND)));
  if (approved.length >= EXPENSE_PREPAID_READ_BOUND || pending.length >= EXPENSE_PREPAID_READ_BOUND) return { ok: false, code: AppErrorCode.EXP_PREPAID_UNAVAILABLE };
  const approvedMinor = approved.filter((row) => row.expenseSystemKey === expenseSystemKey).reduce((sum, row) => sum + row.amountMinor, 0);
  const period = await checkPostingAllowed(ctx, orgId, draft.asOfDate);
  return { ok: true, basis: {
    draft, openingDate: draft.asOfDate, currency: draft.currency, startYearMonth: toYearMonth(draft.asOfDate), expenseAccount, openingDebitMinor, approvedMinor,
    remainingCeilingMinor: Math.max(openingDebitMinor - approvedMinor, 0), periodOpen: period.ok, otherPending: pending.some((row) => row._id !== selfId),
  } };
}

export { validExpensePrepaidFigures };

/** Is a retry the same request? Same requester, opening, title, amount, account and term. */
export function sameCorrectionRequest(row: Doc<"openingExpensePrepaidCorrections">, requester: Id<"users">, draftId: Id<"openingBalanceDrafts">,
  title: string, amountMinor: number, expenseSystemKey: string, termMonths: number): boolean {
  return row.requestedBy === requester && row.openingDraftId === draftId && row.title === title && row.amountMinor === amountMinor &&
    row.expenseSystemKey === expenseSystemKey && row.termMonths === termMonths;
}

/**
 * Engine-side proof, called from `postAccountingEvent` for this event type only. Whatever the caller sent, the posting
 * must equal what the stored request and the opening entry say, so no internal caller can post another amount or date.
 */
export async function requireExpensePrepaidPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const unverified = () => new ConvexError("The correction could not be verified.");
  if (command.sourceType !== EXPENSE_PREPAID_SOURCE || command.eventVersion !== EXPENSE_PREPAID_VERSION) throw unverified();
  const parsed = expensePrepaidPayload.safeParse(command.payload);
  if (!parsed.success) throw unverified();
  const payload = parsed.data;
  const rowId = ctx.db.normalizeId("openingExpensePrepaidCorrections", payload.correctionId);
  if (!rowId || command.sourceId !== payload.correctionId || command.idempotencyKey !== expensePrepaidKey(payload.correctionId)) throw unverified();
  const row = await ctx.db.get(rowId);
  if (!row || row.orgId !== command.orgId || row.status !== "PENDING" || String(row.openingDraftId) !== payload.openingDraftId ||
      row.amountMinor !== payload.amountMinor || row.expenseSystemKey !== payload.expenseSystemKey ||
      !validExpensePrepaidFigures(row.title, row.amountMinor, row.termMonths)) throw unverified();
  const loaded = await loadCorrectionBasis(ctx, command.orgId, row.expenseSystemKey, row._id);
  if (!loaded.ok) throw unverified();
  const { basis } = loaded;
  const prepaid = await activeSystemAccount(ctx, command.orgId, SYSTEM_KEYS.PREPAID_EXPENSES);
  if (!prepaid || blockingCode(basis, row.expenseSystemKey, row.amountMinor) !== null || basis.draft._id !== row.openingDraftId ||
      command.accountingDate !== basis.openingDate || row.openingDate !== basis.openingDate || row.startYearMonth !== basis.startYearMonth ||
      basis.currency.toUpperCase() !== command.currency.toUpperCase() || row.currency.toUpperCase() !== command.currency.toUpperCase()) throw unverified();
}
