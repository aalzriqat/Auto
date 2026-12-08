// Schedule lifecycle writes called from expenses.ts in its mutation context.

import { ConvexError } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { toYearMonth } from "../expenseAmortization";
import { resolvePrepaidScheduleSource } from "../openingPrepaidBasis";

// ─── Schedule lifecycle helpers (called from expenses.ts, mutation context) ───

/**
 * Creates the amortization schedule for a freshly-posted prepaid expense.
 * Idempotent per expense: a retry (e.g. a re-posted expense) reuses the
 * existing row rather than double-scheduling. `totalMinor` is the NET (ex-VAT)
 * amount actually debited to the Prepaid Expenses asset, so recognition releases
 * exactly what was capitalized. `startDate` is the expense's amortizationStartDate
 * when the coverage begins after payment, else its payment date.
 */
export async function createPrepaidScheduleForExpense(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    expenseId: Id<"expenses">;
    currency: string;
    totalMinor: number;
    termMonths: number;
    expenseSystemKey: string;
    startDate: number;
  }
): Promise<Id<"prepaidExpenseSchedules"> | null> {
  if (args.totalMinor <= 0 || args.termMonths <= 0) return null;

  const existing = await ctx.db
    .query("prepaidExpenseSchedules")
    .withIndex("by_expense", (q) => q.eq("expenseId", args.expenseId))
    .first();
  if (existing) {
    const source = await resolvePrepaidScheduleSource(ctx, args.orgId, existing._id);
    if (source.kind !== "EXPENSE" || source.expenseId !== args.expenseId) {
      throw new ConvexError("The prepaid source cannot be verified for a schedule retry.");
    }
    return existing._id;
  }

  return await ctx.db.insert("prepaidExpenseSchedules", {
    orgId: args.orgId,
    expenseId: args.expenseId,
    currency: args.currency,
    totalMinor: args.totalMinor,
    termMonths: args.termMonths,
    expenseSystemKey: args.expenseSystemKey,
    startYearMonth: toYearMonth(args.startDate),
    recognizedMinor: 0,
    monthsRecognized: 0,
    status: "ACTIVE",
    createdAt: Date.now(),
  });
}

/**
 * Marks a schedule CANCELLED (its expense is being reversed). The GL clawback
 * of already-posted amortization is handled separately by
 * hookPrepaidExpenseAmortizationsReversed; this just stops future recognition.
 */
export async function cancelPrepaidScheduleForExpense(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  expenseId: Id<"expenses">
): Promise<Id<"prepaidExpenseSchedules"> | null> {
  const schedule = await ctx.db
    .query("prepaidExpenseSchedules")
    .withIndex("by_expense", (q) => q.eq("expenseId", expenseId))
    .first();
  if (!schedule || schedule.orgId !== orgId) return null;
  const source = await resolvePrepaidScheduleSource(ctx, orgId, schedule._id);
  if (source.kind !== "EXPENSE" || source.expenseId !== expenseId) {
    throw new ConvexError("The prepaid source cannot be verified for expense reversal.");
  }
  if (schedule.status !== "CANCELLED") {
    await ctx.db.patch(schedule._id, { status: "CANCELLED" });
  }
  return schedule._id;
}
