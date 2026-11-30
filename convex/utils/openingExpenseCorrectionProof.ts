import { z } from "zod";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { SYSTEM_KEYS, type SystemKey } from "./defaultChart";

/**
 * SCRUM-1054 (ADR 2026-11-29): an amount two people attest sits inside the posted opening entry's debit to one expense
 * account and is moved to Prepaid Expenses (1450) by one posted journal, with one schedule that spreads it. A leaf module
 * on purpose: the posting rule, the engine hook, the command and the prepaid source resolver all need it and none may
 * import the others. Nothing here trusts a marker or a status field alone: a schedule is believed only while the
 * correction, its event, its journal and the schedule all agree, in both directions.
 */
export const EXPENSE_PREPAID_EVENT = "OPENING_EXPENSE_MOVED_TO_PREPAID";
export const EXPENSE_PREPAID_SOURCE = "openingExpensePrepaidCorrections";
export const EXPENSE_PREPAID_VERSION = 1;
export const EXPENSE_PREPAID_TERM_MAX = 60;
export const EXPENSE_PREPAID_TITLE_MAX = 200;
/** `.take(n)` gives no signal that more rows exist, so a bounded read that returns this many is treated as unprovable. */
export const EXPENSE_PREPAID_READ_BOUND = 500;

export function expensePrepaidKey(correctionId: string): string {
  return `opening_expense_prepaid_${correctionId}`;
}

/** The row key of a schedule made by a correction: a namespace no opening allocation row can have. */
export function expensePrepaidRowKey(correctionId: string): string {
  return `correction:${correctionId}`;
}

export const expensePrepaidPayload = z.object({
  correctionId: z.string().min(1),
  openingDraftId: z.string().min(1),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  expenseSystemKey: z.string().min(1),
}).strict();

/** Whole positive minor-unit amount, a title, and a term of 1 to 60 months. */
export function validExpensePrepaidFigures(title: string, amountMinor: number, termMonths: number): boolean {
  const trimmed = title.trim();
  return trimmed.length > 0 && trimmed.length <= EXPENSE_PREPAID_TITLE_MAX && Number.isSafeInteger(amountMinor) && amountMinor > 0 &&
    Number.isSafeInteger(termMonths) && termMonths >= 1 && termMonths <= EXPENSE_PREPAID_TERM_MAX;
}

/** What the monthly job recognises each month: remaining balance over remaining months, rounded down, the last month taking the rest (prepaidExpenses.ts `amortizeScheduleForMonth`). */
export function monthlyShares(totalMinor: number, termMonths: number): number[] {
  const shares: number[] = [];
  let remaining = totalMinor;
  for (let left = termMonths; left >= 1; left--) {
    const share = left <= 1 ? remaining : Math.floor(remaining / left);
    shares.push(share);
    remaining -= share;
  }
  return shares;
}

type Reader = QueryCtx | MutationCtx;

/** The active account the engine would resolve for a system key (earliest created), or null. */
export async function activeSystemAccount(ctx: Reader, orgId: Id<"organizations">, key: SystemKey | string): Promise<Doc<"chartOfAccounts"> | null> {
  const rows = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", key)).take(EXPENSE_PREPAID_READ_BOUND);
  const active = rows.filter((row) => row.active);
  return active.reduce<Doc<"chartOfAccounts"> | null>((oldest, row) => (oldest === null || row._creationTime < oldest._creationTime ? row : oldest), null);
}

/**
 * The basis date (the correction journal's accounting date) of a schedule made by a correction, or null when anything
 * disagrees. The marker on the schedule is checked against the one APPROVED correction of the same organisation that
 * points back at it, so removing the marker cannot turn it into an ordinary schedule and adding one cannot promote an
 * ordinary schedule. Same amount, key, start and term; no reduction; the journal holds the 1450 debit.
 */
export async function verifiedCorrectionBasisDate(
  ctx: Reader, orgId: Id<"organizations">, schedule: Extract<Doc<"prepaidExpenseSchedules">, { kind: "OPENING" }>,
): Promise<number | null> {
  const markerId = schedule.correctionId;
  if (!markerId) return null;
  const approved = await ctx.db.query("openingExpensePrepaidCorrections")
    .withIndex("by_org_schedule_status", (q) => q.eq("orgId", orgId).eq("scheduleId", schedule._id).eq("status", "APPROVED")).take(2);
  const [row] = approved;
  if (approved.length !== 1 || !row || row._id !== markerId || !row.eventId || !row.journalEntryId) return null;
  if (row.amountMinor !== schedule.totalMinor || row.expenseSystemKey !== schedule.expenseSystemKey || row.startYearMonth !== schedule.startYearMonth ||
      row.termMonths !== schedule.termMonths || row.title.trim() !== schedule.title || row.currency !== schedule.currency ||
      row.openingDraftId !== schedule.openingBalanceDraftId || schedule.openingRowKey !== expensePrepaidRowKey(String(row._id)) ||
      row.openingDate !== schedule.openingBalanceDate) return null;
  const [event, journal, draft] = await Promise.all([ctx.db.get(row.eventId), ctx.db.get(row.journalEntryId), ctx.db.get(row.openingDraftId)]);
  if (!event || !journal || !draft || draft.orgId !== orgId || draft.status !== "POSTED" || draft.asOfDate !== row.openingDate) return null;
  if (event.orgId !== orgId || journal.orgId !== orgId || event.status !== "POSTED" || event.eventType !== EXPENSE_PREPAID_EVENT ||
      event.sourceType !== EXPENSE_PREPAID_SOURCE || event.sourceId !== String(row._id) || event.eventVersion !== EXPENSE_PREPAID_VERSION ||
      event.idempotencyKey !== expensePrepaidKey(String(row._id)) || event.journalEntryId !== journal._id) return null;
  const payload = expensePrepaidPayload.safeParse(event.payload);
  if (!payload.success || payload.data.correctionId !== String(row._id) || payload.data.openingDraftId !== String(row.openingDraftId) ||
      payload.data.amountMinor !== row.amountMinor || payload.data.expenseSystemKey !== row.expenseSystemKey) return null;
  if (journal.status !== "POSTED" || journal.reversedByJournalEntryId || journal.category !== "ADJUSTMENT" || journal.sourceType !== EXPENSE_PREPAID_SOURCE ||
      journal.sourceId !== String(row._id) || journal.accountingEventId !== event._id || journal.accountingDate !== row.openingDate ||
      journal.currency !== schedule.currency) return null;
  const [prepaid, expense] = await Promise.all([activeSystemAccount(ctx, orgId, SYSTEM_KEYS.PREPAID_EXPENSES), activeSystemAccount(ctx, orgId, row.expenseSystemKey)]);
  if (!prepaid || !expense || prepaid._id === expense._id) return null;
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).take(EXPENSE_PREPAID_READ_BOUND);
  if (lines.length !== 2 || lines.some((line) => line.orgId !== orgId || line.accountingDate !== row.openingDate)) return null;
  const net = (accountId: Id<"chartOfAccounts">) => lines.filter((line) => line.accountId === accountId).reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0);
  return net(prepaid._id) === row.amountMinor && net(expense._id) === -row.amountMinor ? journal.accountingDate : null;
}
