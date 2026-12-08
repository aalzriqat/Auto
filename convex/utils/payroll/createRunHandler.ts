import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { requireTenantAuth } from "../tenancy";
import { PERMISSIONS } from "../permissions";
import { getOrgCurrency } from "../../accounting/workflowHooks";
import { collectOpeningCommissions } from "../openingCommissionBasis";
import { outstandingAdvanceMinor } from "./advanceBalances";
import { collectUnpaidCommissionLines, collectUnpaidCommissions, resolveSalariesForPeriod } from "./payrollRunSources";

export async function createRunHandler(
  ctx: MutationCtx,
  args: { orgId: Id<"organizations">; periodYear: number; periodMonth: number }
) {
  try {
    const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
    // Integer + range validation: NaN/fractional values slip past a bare
    // `< 1 || > 12` (NaN comparisons are false) and would then poison
    // Date.UTC below and persist a run under a different period than it
    // computed its cutoff for.
    if (!Number.isInteger(args.periodMonth) || args.periodMonth < 1 || args.periodMonth > 12) {
      throw new ConvexError("Month must be a whole number between 1 and 12.");
    }
    if (!Number.isInteger(args.periodYear) || args.periodYear < 2000 || args.periodYear > 2200) {
      throw new ConvexError("Year must be a valid whole number.");
    }
    // Reject a period that lies entirely in the future: salary is earned by
    // working the month, so a run cannot be drafted before the month has begun
    // (there is no advance-payroll workflow). The current, in-progress month is
    // allowed (dealerships commonly run payroll before month-end).
    if (Date.UTC(args.periodYear, args.periodMonth - 1, 1) > Date.now()) {
      throw new ConvexError("Cannot create a payroll run for a future period.");
    }

    const clash = await ctx.db
      .query("payrollRuns")
      .withIndex("by_org_period", (q) =>
        q.eq("orgId", args.orgId).eq("periodYear", args.periodYear).eq("periodMonth", args.periodMonth)
      )
      .filter((q) => q.neq(q.field("status"), "CANCELLED"))
      .first();
    if (clash) {
      throw new ConvexError("A payroll run already exists for this period.");
    }

    const currency = await getOrgCurrency(ctx, args.orgId);
    const now = Date.now();
    // Last millisecond of the payroll month (UTC): both the salary cutoff and
    // the accrual accounting date, so a retroactive run recognizes its expense
    // in the period worked, not the month it happens to be approved in.
    const periodEndMs = Date.UTC(args.periodYear, args.periodMonth, 1) - 1;

    // Only members with a still-active membership are on payroll — a deleted
    // or offboarding membership must NOT keep drawing salary. A former
    // employee's final settlement for a period they worked is a separate
    // manual adjustment, not an automatic monthly sweep.
    const activeMemberIds = new Set(
      (
        await ctx.db
          .query("memberships")
          .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
          .collect()
      )
        .filter((m) => !m.offboardingStatus)
        .map((m) => m.userId)
    );

    const salaryByUser = await resolveSalariesForPeriod(ctx, args.orgId, periodEndMs, currency, activeMemberIds);
    const commissionByUser = await collectUnpaidCommissions(ctx, args.orgId, currency, activeMemberIds, periodEndMs);

    const lineCommissionByUser = await collectUnpaidCommissionLines(
      ctx, args.orgId, currency, activeMemberIds, periodEndMs
    );

    const openingByUser = await collectOpeningCommissions(ctx, args.orgId, currency, activeMemberIds, periodEndMs);
    const userIds = new Set<string>([
      ...openingByUser.keys(),
      ...salaryByUser.keys(),
      ...commissionByUser.keys(),
      ...lineCommissionByUser.keys(),
    ]);

    // Build every payslip BEFORE inserting the run, so an empty period (no
    // salaries, no commissions) is rejected instead of leaving a zero-item
    // draft that blocks the period until someone cancels it.
    let totalGross = 0;
    let totalNet = 0;
    const itemPayloads: {
      userId: Id<"users">;
      baseSalaryMinor: number;
      commissionMinor: number;
      advanceDeductionMinor: number;
      grossMinor: number;
      netMinor: number;
      commissionSaleIds: Id<"sales">[];
      commissionLineIds: Id<"dealCommissionLines">[];
      openingCommissionMinor: number;
      openingCommissionLiabilityIds: Id<"openingCommissionLiabilities">[];
    }[] = [];
    for (const uid of userIds) {
      const userId = uid as Id<"users">;
      const baseSalaryMinor = salaryByUser.get(uid) ?? 0;
      const commission = commissionByUser.get(uid) ?? { minor: 0, saleIds: [] };
      const lineCommission = lineCommissionByUser.get(uid) ?? { minor: 0, lineIds: [] };
      const commissionTotalMinor = commission.minor + lineCommission.minor;
      const opening = openingByUser.get(uid) ?? { minor: 0, liabilityIds: [] };
      const grossMinor = baseSalaryMinor + commissionTotalMinor + opening.minor;
      if (grossMinor <= 0) continue;

      const outstanding = await outstandingAdvanceMinor(ctx, args.orgId, userId, currency);
      const advanceDeductionMinor = Math.min(outstanding, grossMinor);
      const netMinor = grossMinor - advanceDeductionMinor;
      itemPayloads.push({
        userId,
        baseSalaryMinor,
        commissionMinor: commissionTotalMinor,
        advanceDeductionMinor,
        grossMinor,
        netMinor,
        commissionSaleIds: commission.saleIds,
        commissionLineIds: lineCommission.lineIds,
        openingCommissionMinor: opening.minor,
        openingCommissionLiabilityIds: opening.liabilityIds,
      });
      totalGross += grossMinor;
      totalNet += netMinor;
    }
    if (itemPayloads.length === 0) {
      throw new ConvexError(
        "Nothing to pay for this period: no member has a salary or an unpaid commission."
      );
    }

    const runId = await ctx.db.insert("payrollRuns", {
      orgId: args.orgId,
      periodYear: args.periodYear,
      periodMonth: args.periodMonth,
      currency,
      status: "DRAFT",
      totalGrossMinor: totalGross,
      totalNetMinor: totalNet,
      accountingDate: periodEndMs,
      createdBy: user._id,
      createdAt: now,
      updatedAt: now,
    });
    for (const p of itemPayloads) {
      await ctx.db.insert("payrollItems", {
        orgId: args.orgId,
        runId,
        userId: p.userId,
        baseSalaryMinor: p.baseSalaryMinor,
        commissionMinor: p.commissionMinor,
        otherEarningsMinor: 0,
        advanceDeductionMinor: p.advanceDeductionMinor,
        otherDeductionMinor: 0,
        grossMinor: p.grossMinor,
        netMinor: p.netMinor,
        currency,
        commissionSaleIds: p.commissionSaleIds,
        commissionLineIds: p.commissionLineIds,
        ...(p.openingCommissionLiabilityIds.length ? { openingCommissionMinor: p.openingCommissionMinor, openingCommissionLiabilityIds: p.openingCommissionLiabilityIds } : {}),
        createdAt: now,
      });
    }
    return runId;
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    console.error("payroll.createRun failed", error);
    throw new ConvexError("An unexpected error occurred. Please try again later.");
  }
}
