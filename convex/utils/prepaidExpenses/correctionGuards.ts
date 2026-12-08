// Refusals and input rules shared by the direct and the maker-checker correction paths.

import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Id, Doc } from "../../_generated/dataModel";
import { getOpenPeriodForDate } from "../postingPeriod";
import type { PaymentMethod } from "../paymentMethods";
import { postedSourceExpenseEvent } from "../prepaidSourceLedger";
import { resolvePrepaidScheduleSource } from "../openingPrepaidBasis";
import { toMinorUnits, assertValidMinorAmount } from "../money";
import { requireActiveBankInCurrency } from "../bankAccountGuards";

export const openingCorrectionMessage = "Opening prepaid corrections require a separate finance review. Nothing has changed.";

export async function requireExpenseBackedCorrection(ctx: QueryCtx | MutationCtx, schedule: Doc<"prepaidExpenseSchedules">): Promise<void> {
  const source = await resolvePrepaidScheduleSource(ctx, schedule.orgId, schedule._id);
  if (source.kind !== "EXPENSE") throw new ConvexError(openingCorrectionMessage);
}

/**
 * Blocks any correction that would post a GL entry against a prepaid asset the
 * ledger has never seen. A write-off debits the expense account and credits
 * Prepaid Expenses; a refund credits Prepaid Expenses (and input VAT) against
 * cash. Both are pure credits to an asset — if the EXPENSE_POSTED that should
 * have debited it is still queued, they leave a negative Prepaid Expenses
 * balance (and negative input VAT) with no offsetting debit anywhere. The
 * queued original does block the period close, but an unclosable period and a
 * nonsensical balance sheet is not the same thing as a correct entry, and it
 * lands an accountant in a state they can only unpick by understanding the
 * outbox internals.
 *
 * amortizeScheduleForMonth has refused to run in exactly this situation since
 * it was written ("source_expense_not_posted"); corrections were simply never
 * given the same guard. A term-only correction is still allowed — it posts
 * nothing, it only reshapes future recognition.
 *
 * "Posted" alone isn't enough: it has to be posted *by* the date this
 * correction books at. The two are dated from different clocks — EXPENSE_POSTED
 * takes the expense's own `date` (expenses.ts), while a correction books at
 * wall-clock now — and nothing stops an expense being dated in the future. So a
 * prepayment dated 1 December, entered and posted in July into an open annual
 * period, is genuinely POSTED while its debit sits five months ahead of a
 * refund booked today: the asset goes negative from July until December, when
 * the debit finally lands. Comparing accountingDate against the correction's own
 * date is what makes the guard about the ledger's timeline rather than about
 * row existence.
 */
export async function requireSourceExpensePostedForGlCorrection(
  ctx: MutationCtx,
  schedule: Doc<"prepaidExpenseSchedules">,
  amounts: { refundMinor: number; writeOffMinor: number },
  correctionDate: number
): Promise<void> {
  await requireExpenseBackedCorrection(ctx, schedule);
  if (amounts.refundMinor <= 0 && amounts.writeOffMinor <= 0) return;
  if (schedule.kind === "OPENING") throw new ConvexError(openingCorrectionMessage);
  const posted = await postedSourceExpenseEvent(ctx, schedule.orgId, schedule.expenseId);
  if (!posted) {
    throw new ConvexError(
      "This prepaid expense hasn't posted to the ledger yet, so it can't be refunded or written off — that would credit a Prepaid Expenses balance that was never debited. Resolve the pending accounting event first (Accounting → Setup), then try again. Changing the amortization term is still allowed."
    );
  }
  if (posted.accountingDate > correctionDate) {
    throw new ConvexError(
      "This prepaid expense is recognized in the ledger on a later date than this correction, so refunding or writing it off now would credit a Prepaid Expenses balance that doesn't exist yet — leaving the asset negative until the original entry's date is reached. Changing the amortization term is still allowed."
    );
  }
}

/** Last millisecond of the UTC day containing `now`. */
function endOfDayMs(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999);
}

/**
 * Vets an accountant-chosen correction date, which is the only date here that
 * isn't the system's own clock and so the only one that can be wrong.
 *
 * Two rules beyond the source-ordering guard (which
 * requireSourceExpensePostedForGlCorrection applies to this same date):
 *
 * - **Not in the future.** A refund or write-off records something that has
 *   already happened; there is no vendor credit note you have not received yet.
 *   Bounded at the end of the UTC day AFTER now — a full day of grace — because
 *   the accountant's "today" is their local date, and a user ahead of UTC (the
 *   +3 target market, in the first hours of their day) picks a calendar date
 *   that is already "tomorrow" in UTC. Bounding at end-of-today-UTC would reject
 *   their genuine today at exactly the month boundary this feature exists to get
 *   right. Max real offset is +14h, well inside the day of grace; a date two or
 *   more days ahead is future in every timezone and still refused, and the
 *   open-period and ordering guards below are the real safety anyway.
 * - **Inside an OPEN period.** Not merely "not closed": a closed period has been
 *   filed and must not be restated, and a date with no period at all would post
 *   nowhere — it would queue against a month that may never open, which is
 *   silent failure dressed as success. Both deserve an answer now, while the
 *   accountant is looking at the dialog and can pick a date that works.
 *
 * The default (no date given) deliberately keeps its old behaviour and queues,
 * because "now" queueing is what every other hook does for an org whose periods
 * aren't set up; only an explicit claim about when something happened earns an
 * explicit answer about whether the books can take it.
 */
export async function requireUsableCorrectionAccountingDate(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  accountingDate: number,
  now: number
): Promise<void> {
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  if (accountingDate > endOfDayMs(now + ONE_DAY_MS)) {
    throw new ConvexError(
      "A correction can't be dated in the future — record it on the date the refund or credit note actually happened."
    );
  }
  const period = await getOpenPeriodForDate(ctx, orgId, accountingDate);
  if (!period) {
    throw new ConvexError(
      "There's no open accounting period covering that date, so this correction can't post there. Reopen the period (or pick a date inside an open one) and try again."
    );
  }
}

// ─── Corrections: partial refund / non-refundable write-off / term change ────

/**
 * How much input VAT is still eligible to be refunded against this schedule:
 * the source expense's own original taxAmount, minus whatever VAT this
 * schedule's corrections have already refunded. Tax isn't part of the
 * prepaid asset (schedule totals are net by design), so this is tracked
 * against the expense's taxAmount rather than the schedule's remaining
 * balance. Shared by correctSchedule's own validation and the read-only
 * query the correction dialog uses to show the cap as helper text.
 */
export async function remainingRefundableTaxMinorForSchedule(
  ctx: QueryCtx | MutationCtx,
  schedule: Doc<"prepaidExpenseSchedules">
): Promise<number> {
  if (schedule.kind === "OPENING") return 0;
  const expense = await ctx.db.get(schedule.expenseId);
  const originalTaxMinor = expense?.taxAmount ? toMinorUnits(expense.taxAmount, schedule.currency) : 0;
  const priorCorrections = await ctx.db
    .query("prepaidScheduleCorrections")
    .withIndex("by_schedule", (q) => q.eq("scheduleId", schedule._id))
    .collect();
  const alreadyRefundedTaxMinor = priorCorrections.reduce((sum, c) => sum + (c.refundTaxMinor ?? 0), 0);
  return Math.max(originalTaxMinor - alreadyRefundedTaxMinor, 0);
}

export interface CorrectionInputs {
  refundMinor: number;
  refundTaxMinor: number;
  refundPaymentMethod?: PaymentMethod;
  refundBankAccountId?: Id<"bankAccounts">;
  writeOffMinor: number;
  newTermMonths: number;
}

export async function requireCorrectionRefundBank(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  currency: string,
  inputs: CorrectionInputs
): Promise<void> {
  const bankFunded = inputs.refundMinor > 0 &&
    (inputs.refundPaymentMethod === "BANK_TRANSFER" || inputs.refundPaymentMethod === "CARD");
  if (bankFunded) {
    await requireActiveBankInCurrency(ctx, {
      orgId, bankAccountId: inputs.refundBankAccountId, currency,
      missingMessage: "Choose the physical bank account that received this prepaid refund. Nothing has been recorded.",
      currencySubject: "prepaid refund",
    });
  } else if (inputs.refundBankAccountId) {
    throw new ConvexError("This prepaid correction does not post a bank refund; remove the bank selection.");
  }
}

/**
 * All the business-rule validation for a schedule correction, independent of
 * whether it's about to apply directly or is only being checked before
 * queuing a maker-checker approval request — both paths must reject the same
 * inputs, so an accountant never gets a "this looks fine" acknowledgment for
 * a request that would fail validation again at approval time.
 */
export function validateCorrectionInputs(
  schedule: Doc<"prepaidExpenseSchedules">,
  inputs: CorrectionInputs,
  remainingRefundableTaxMinor: number
): void {
  const { refundMinor, refundTaxMinor, writeOffMinor, newTermMonths } = inputs;
  // Every other check in this function is a comparison, and every comparison
  // against NaN is false — including the remaining-balance cap below and the
  // `writeOffMinor > 0` test that decides whether a second approver is needed.
  // Convex accepts NaN as a valid v.number(), so a non-finite amount passed
  // validation, skipped the maker-checker gate, and was patched onto totalMinor,
  // poisoning the schedule's arithmetic permanently. Validate fail-closed first,
  // so the comparisons that follow only ever see real integers.
  assertValidMinorAmount(refundMinor, "refund amount");
  assertValidMinorAmount(writeOffMinor, "write-off amount");
  assertValidMinorAmount(refundTaxMinor, "refund VAT amount");
  if (refundMinor > 0 && !inputs.refundPaymentMethod) {
    throw new ConvexError("A payment method is required to record a refund.");
  }
  if (refundTaxMinor > 0 && refundMinor <= 0) {
    throw new ConvexError("A VAT refund requires a net refund amount alongside it.");
  }
  if (refundTaxMinor > 0 && refundTaxMinor > remainingRefundableTaxMinor) {
    throw new ConvexError(
      `VAT refund (${refundTaxMinor}) cannot exceed the remaining refundable input VAT (${remainingRefundableTaxMinor}).`
    );
  }

  const termChanged = newTermMonths !== schedule.termMonths;
  if (refundMinor === 0 && writeOffMinor === 0 && !termChanged) {
    throw new ConvexError("No change specified — provide a refund, write-off, or new term.");
  }
  if (!Number.isInteger(newTermMonths) || newTermMonths < 1 || newTermMonths > 600) {
    throw new ConvexError("Term must be a whole number of months, between 1 and 600.");
  }
  const monthsRecognized = schedule.monthsRecognized ?? 0;
  if (newTermMonths < monthsRecognized) {
    throw new ConvexError(
      `Term cannot be shortened below the ${monthsRecognized} month(s) already recognized. Use a write-off for the remainder instead.`
    );
  }

  const remainingMinor = Math.max(schedule.totalMinor - schedule.recognizedMinor, 0);
  if (refundMinor + writeOffMinor > remainingMinor) {
    throw new ConvexError(
      `Refund + write-off (${refundMinor + writeOffMinor}) cannot exceed the unrecognized remainder (${remainingMinor}).`
    );
  }

  // A term equal to monthsRecognized leaves zero future months for
  // amortizeScheduleForMonth to ever recognize — if the refund/write-off
  // doesn't also cover the entire remainder, the leftover balance would sit
  // ACTIVE in the Prepaid Expenses asset forever with no path to expense it.
  if (newTermMonths <= monthsRecognized && refundMinor + writeOffMinor < remainingMinor) {
    throw new ConvexError(
      "The corrected term leaves no future month to recognize the remaining balance — either keep at least one month beyond what's already recognized, or write off/refund the full remainder."
    );
  }
}
