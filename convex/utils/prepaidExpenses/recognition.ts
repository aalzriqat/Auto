// Monthly recognition: the one path that decides what a schedule recognizes and when.

import type { MutationCtx } from "../../_generated/server";
import type { Id, Doc } from "../../_generated/dataModel";
import { hookPrepaidExpenseAmortized } from "../../accounting/workflowHooks";
import { yearMonthStringIndex, yearMonthFromIndex, occurredAtForMonthIndex } from "../expenseAmortization";
import { resolvePrepaidScheduleSource } from "../openingPrepaidBasis";

/**
 * Recognizes one calendar month for one schedule, if due. Idempotent: a
 * re-call for a month at or before the last recognized one is a no-op. Shared
 * handler behind both the internalMutation (cron/tests) and catchUpPrepaidSchedule.
 */
export async function amortizeScheduleForMonth(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    scheduleId: Id<"prepaidExpenseSchedules">;
    yearMonth: string; // "YYYY-MM" — the calendar month being recognized
    occurredAt: number;
    systemActorId: Id<"users">;
  }
): Promise<{ posted: boolean; reason?: string; amountMinor?: number }> {
  const schedule = await ctx.db.get(args.scheduleId);
  if (!schedule || schedule.orgId !== args.orgId) return { posted: false, reason: "not_found" };
  if (schedule.status !== "ACTIVE") return { posted: false, reason: "not_active" };

  // Don't release the asset before it's been booked: the schedule is created
  // ACTIVE as soon as the expense is marked paid, but the EXPENSE_POSTED entry
  // that debits Prepaid Expenses may still be queued (no open period at
  // posting time). Recognizing first would credit an asset that isn't there
  // yet. Wait until the source expense has actually posted; the next run
  // catches it up once it does.
  const source = await resolvePrepaidScheduleSource(ctx, args.orgId, args.scheduleId);
  if (source.kind === "UNAVAILABLE") return { posted: false, reason: "source_unavailable" };
  if (source.basisDate === null) return { posted: false, reason: "source_expense_not_posted" };
  if (source.kind === "OPENING" && Date.now() < source.basisDate) {
    return { posted: false, reason: "opening_basis_in_future" };
  }

  // Strict month ordering (lexicographic "YYYY-MM"): never recognize a month
  // at or before the last one already recognized — that would double-post.
  if (schedule.lastRecognizedYearMonth && args.yearMonth <= schedule.lastRecognizedYearMonth) {
    return { posted: false, reason: "not_after_last_recognized_month" };
  }

  // Calendar-aligned: how many whole recognition months have elapsed by the
  // end of args.yearMonth (month of the expense counts as month 1, matching
  // reports.ts's +1 convention). Recognize the delta between what's due
  // through this month and what's already been recognized — so a skipped
  // month is caught up in one posting and the cumulative always equals the
  // authoritative schedule.
  const monthsElapsedTarget = Math.min(
    Math.max(yearMonthStringIndex(args.yearMonth) - yearMonthStringIndex(schedule.startYearMonth) + 1, 0),
    schedule.termMonths
  );
  const alreadyRecognizedMonths = schedule.monthsRecognized ?? 0;
  if (monthsElapsedTarget <= alreadyRecognizedMonths) {
    return { posted: false, reason: "nothing_due_yet" };
  }

  // Recognize one calendar month's share at a time (looping internally when
  // this call catches up more than one month at once), computed from what's
  // actually left — remaining balance / remaining months — rather than a
  // whole-curve recompute from month 0 via recognizedThroughMonthsMinor.
  // Necessary because correctSchedule can change totalMinor/termMonths
  // mid-stream: a pure "floor(monthsElapsed * totalMinor / termMonths)"
  // recompute assumes every prior month was posted at the CURRENT total/term,
  // which stops being true the moment a correction changes either — it would
  // silently misstate every future month by however much the correction
  // shifted the curve (verified: a 300 write-off on a 1200/12mo schedule
  // after 3 months posted moved month 4 from 75 to 66.67 once fixed). This
  // iterative form re-derives every month from the schedule's CURRENT
  // remaining balance instead, so already-posted months are never implicated
  // and a corrected schedule always still finishes exactly at its (possibly
  // reduced) total. For a schedule that's never been corrected it produces
  // byte-identical results to the old whole-curve formula — both are
  // standard floor-division fair-share algorithms that coincide month by
  // month — so this changes nothing for the common case.
  let amountMinor = 0;
  let remainingMinor = schedule.totalMinor - schedule.recognizedMinor;
  let remainingMonths = schedule.termMonths - alreadyRecognizedMonths;
  for (let m = alreadyRecognizedMonths + 1; m <= monthsElapsedTarget; m++) {
    const monthShare = remainingMonths <= 1 ? remainingMinor : Math.floor(remainingMinor / remainingMonths);
    amountMinor += monthShare;
    remainingMinor -= monthShare;
    remainingMonths -= 1;
  }
  if (amountMinor <= 0) return { posted: false, reason: "fully_amortized" };

  const newRecognizedMinor = schedule.recognizedMinor + amountMinor;
  await ctx.db.patch(args.scheduleId, {
    recognizedMinor: newRecognizedMinor,
    monthsRecognized: monthsElapsedTarget,
    lastRecognizedYearMonth: args.yearMonth,
    status: newRecognizedMinor >= schedule.totalMinor ? "FULLY_AMORTIZED" : "ACTIVE",
  });

  // Never credit the asset before its own debit. The two dates come off
  // different clocks: EXPENSE_POSTED takes the expense's `date`, while the
  // in-progress month is dated min(end-of-month, now) — so an expense dated
  // later in its own start month than the day this runs (paid on the 25th, cron
  // on the 5th) would release an asset that the ledger doesn't show as booked
  // until twenty days later, leaving Prepaid Expenses negative in between.
  //
  // Dated at the debit rather than refused: this is a valid schedule whose asset
  // really is booked, and refusing it would stall recognition — and the period
  // close that checks recognition is caught up — over a few days' skew. The
  // clamp cannot push recognition out of the month it recognizes, because
  // expenses.ts forbids an amortizationStartDate earlier than the expense's own
  // month: the debit therefore always falls at or before the end of the start
  // month. (Recognition never runs ahead of the debit's month anyway — a month
  // index past the current one is outside catchUpPrepaidSchedule's loop.) The
  // report buckets by payload.yearMonth, not this date, so the month a figure
  // reports in is unaffected either way — see prepaidRecognitionEvents.ts.
  const occurredAt = Math.max(args.occurredAt, source.basisDate);

  await hookPrepaidExpenseAmortized(ctx, {
    orgId: args.orgId,
    scheduleId: args.scheduleId,
    yearMonth: args.yearMonth,
    amountMinor,
    currency: schedule.currency,
    expenseSystemKey: schedule.expenseSystemKey,
    actorId: args.systemActorId,
    occurredAt,
  });

  return { posted: true, amountMinor };
}

/**
 * Catches up one ACTIVE schedule through `throughYearMonth` (inclusive), one
 * GL posting per missing month, stopping early if the source basis is not
 * available. Shared by the monthly cron and the accountant-triggered manual
 * run (runAmortizationNow / retryAmortization) so both follow byte-identical
 * recognition logic — there is exactly one code path that decides what a
 * schedule recognizes and when.
 */
export async function catchUpPrepaidSchedule(
  ctx: MutationCtx,
  schedule: Doc<"prepaidExpenseSchedules">,
  args: { throughYearMonth: string; now: number; systemActorId: Id<"users"> }
): Promise<{ monthsPosted: number; stoppedReason?: string }> {
  if (schedule.status !== "ACTIVE") return { monthsPosted: 0, stoppedReason: "not_active" };

  const startIdx = yearMonthStringIndex(schedule.startYearMonth);
  const lastIdx = schedule.lastRecognizedYearMonth
    ? yearMonthStringIndex(schedule.lastRecognizedYearMonth)
    : startIdx - 1;
  const fromIdx = Math.max(startIdx, lastIdx + 1);
  const toIdx = Math.min(yearMonthStringIndex(args.throughYearMonth), startIdx + schedule.termMonths - 1);

  let monthsPosted = 0;
  let stoppedReason: string | undefined;
  for (let idx = fromIdx; idx <= toIdx; idx++) {
    const result = await amortizeScheduleForMonth(ctx, {
      orgId: schedule.orgId,
      scheduleId: schedule._id,
      yearMonth: yearMonthFromIndex(idx),
      occurredAt: occurredAtForMonthIndex(idx, args.now),
      systemActorId: args.systemActorId,
    });
    if (result.posted) {
      monthsPosted++;
      continue;
    }
    // A missing or future source basis blocks every later month. Keep that
    // blocker visible to manual retry and failure tracking instead of
    // reporting a clean run that recognized nothing.
    if (["source_expense_not_posted", "source_unavailable", "opening_basis_in_future"].includes(result.reason ?? "")) {
      stoppedReason = result.reason;
      break;
    }
  }
  return { monthsPosted, stoppedReason };
}
