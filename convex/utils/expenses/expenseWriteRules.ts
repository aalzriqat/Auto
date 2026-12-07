import { ConvexError } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { requireOrgMember } from "../tenancy";
import { AppErrorCode, throwAppError } from "../errors";
import { yearMonthIndex } from "../expenseAmortization";

// The refusals and normalisation that every expense write shares. They are
// plain helpers that take the caller's ctx, so create, update, remove and the
// paid-payment boundary each call ONE definition of a rule and everything still
// runs in the caller's single transaction. This is the split Convex documents:
// https://docs.convex.dev/functions/mutation-functions#splitting-up-mutation-code-via-helpers

/**
 * Validates and normalizes the prepaid trio: a prepaid expense must specify a
 * whole number of amortization months (1–600); a non-prepaid one carries none
 * of the three fields. The PREPAID category and the isPrepaid flag are
 * otherwise two independent signals for the same accounting concept that
 * could silently disagree (e.g. category PREPAID with isPrepaid left false) —
 * for new writes, category always implies the flag rather than the two being
 * allowed to drift apart. `expenseDate` is the effective date of the expense
 * itself (the caller passes args.date on create, args.date ?? expense.date on
 * update) — amortizationStartDate can never predate it: recognition can't
 * begin before the prepaid asset was booked. Comparison is month-level (not
 * day-level) because recognition is month-bucketed — a start date a few days
 * earlier in the same calendar month changes nothing. Returns the cleaned
 * values to persist.
 */
export function normalizePrepaidFields(
  category: string,
  isPrepaidArg: boolean | undefined,
  amortizationMonths: number | undefined,
  amortizationStartDate: number | undefined,
  expenseDate: number
): {
  isPrepaid: boolean | undefined;
  amortizationMonths: number | undefined;
  amortizationStartDate: number | undefined;
} {
  const isPrepaid = isPrepaidArg === true || category === "PREPAID";
  if (!isPrepaid) {
    return { isPrepaid: undefined, amortizationMonths: undefined, amortizationStartDate: undefined };
  }
  if (
    amortizationMonths === undefined ||
    !Number.isInteger(amortizationMonths) ||
    amortizationMonths < 1 ||
    amortizationMonths > 600
  ) {
    throw new ConvexError("A prepaid expense must specify a whole number of amortization months between 1 and 600.");
  }
  if (amortizationStartDate !== undefined && yearMonthIndex(amortizationStartDate) < yearMonthIndex(expenseDate)) {
    throw new ConvexError(
      "The amortization start date cannot be earlier than the month the expense was paid — recognition can't begin before the prepaid asset was booked."
    );
  }
  return { isPrepaid: true, amortizationMonths, amortizationStartDate };
}

export async function hasExpenseAccountingExposure(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  expenseId: Id<"expenses">
) {
  const postedEvent = await ctx.db
    .query("accountingEvents")
    .withIndex("by_org_source", (q) =>
      q.eq("orgId", orgId).eq("sourceType", "expenses").eq("sourceId", expenseId.toString())
    )
    .filter((q) => q.eq(q.field("eventType"), "EXPENSE_POSTED"))
    .first();
  if (postedEvent) {
    return true;
  }

  const pendingPost = await ctx.db
    .query("pendingAccountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", `expense_posted_${expenseId}`))
    .first();
  return pendingPost !== null;
}

/**
 * SCRUM-811. Proves a vehicle id is a live car of `orgId`: it exists, belongs to
 * this org and is not deleted. The ONE definition of that refusal, used where a
 * vehicle id is accepted as an argument (create, update) and again at the
 * payment boundary, where the id comes from the STORED expense row instead.
 * Object-level authorization per OWASP API1:2023 (BOLA) and Convex's guidance to
 * check ownership inside every function that takes a document id.
 */
export async function assertLiveOrgVehicle(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  vehicleId: Id<"vehicles">
): Promise<void> {
  const vehicle = await ctx.db.get(vehicleId);
  if (!vehicle || vehicle.isDeleted || vehicle.orgId !== orgId) {
    throw new ConvexError("Vehicle not found in this organization.");
  }
}

/**
 * SCRUM-811. A payer must be an ACTIVE member of the org AND still exist as a
 * user. `requireOrgMember` proves only the membership row, so a membership that
 * outlived its user would otherwise be accepted and later hydrate as a payer.
 * Kept local to expenses on purpose: the shared helper has many callers and is
 * not changed here.
 */
export async function requireExistingOrgPayer(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  payerId: Id<"users">
): Promise<void> {
  await requireOrgMember(
    ctx,
    orgId,
    payerId,
    AppErrorCode.ASSIGNED_USER_NOT_MEMBER,
    "The selected payer is not a member of this organization."
  );
  if (!(await ctx.db.get(payerId))) {
    throwAppError(AppErrorCode.ASSIGNED_USER_NOT_MEMBER, "The selected payer is not a member of this organization.");
  }
}

/**
 * Salary double-booking guard: once the org uses payroll (any active
 * compensation row), salaries must flow through a payroll run — which already
 * books Salaries Expense. A SALARIES expense recorded here too would
 * double-count it. Applied on create AND on any update whose EFFECTIVE category
 * is SALARIES (so a PENDING/OTHER expense can't be flipped to SALARIES+PAID to
 * bypass the create guard). Non-payroll orgs are unaffected.
 */
export async function assertSalaryExpenseAllowed(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  effectiveCategory: string
): Promise<void> {
  if (effectiveCategory !== "SALARIES") return;
  const hasPayroll = await ctx.db
    .query("employeeCompensation")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .filter((q) => q.eq(q.field("active"), true))
    .first();
  if (hasPayroll) {
    throw new ConvexError(
      "This organization uses the Payroll module — record salaries through a payroll run, not as an expense, to avoid double-counting the salary expense."
    );
  }
}
