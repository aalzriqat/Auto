import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { toMinorUnits } from "../money";
import { isCommissionOwed } from "../commission";
import { saleHasActiveDealUnwind } from "../dealUnwindGuard";
import { commissionHeldForUnsettledBalance } from "../commissionBalanceHold";
import { assertSameCurrency } from "../payrollRunGuards";

// What a payroll run sweeps: salaries, sale commissions and extra deal commission lines. Moved verbatim out of convex/payroll.ts (SCRUM-1112 size split); behavior unchanged.

/**
 * Salary (minor units) applicable to a period, per active member. Picks the
 * latest compensation row that took effect on or before the period's end. There
 * is NO fallback to a later row: an employee first paid in July has no June
 * salary, and silently back-paying today's rate for months never worked would
 * fabricate wages. All amounts must already be in the run currency.
 */
export async function resolveSalariesForPeriod(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  periodEndMs: number,
  currency: string,
  activeMemberIds: Set<string>
): Promise<Map<string, number>> {
  const comps = await ctx.db
    .query("employeeCompensation")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .collect();
  const byUser = new Map<string, typeof comps>();
  for (const c of comps) {
    if (!activeMemberIds.has(c.userId)) continue;
    const list = byUser.get(c.userId) ?? [];
    list.push(c);
    byUser.set(c.userId, list);
  }
  const salaryByUser = new Map<string, number>();
  for (const [uid, rows] of byUser) {
    const applicable = rows
      .filter((r) => r.effectiveFrom <= periodEndMs)
      .sort((a, b) => b.effectiveFrom - a.effectiveFrom)[0];
    if (!applicable) continue; // no salary in force for this period → not paid
    assertSameCurrency(applicable.currency, currency, "a salary");
    salaryByUser.set(uid, applicable.monthlySalaryMinor);
  }
  return salaryByUser;
}

/**
 * Completed, unpaid, positive commissions grouped by salesperson (active members
 * only). A run may sweep OLDER outstanding commissions forward, but never one
 * earned AFTER the period — otherwise a retroactive run would recognize a
 * commission expense before the sale happened. `saleDate <= periodEndMs` is the
 * cutoff.
 */
export async function collectUnpaidCommissions(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  currency: string,
  activeMemberIds: Set<string>,
  periodEndMs: number
): Promise<Map<string, { minor: number; saleIds: Id<"sales">[] }>> {
  const sales = await ctx.db
    .query("sales")
    .withIndex("by_org", (q) => q.eq("orgId", orgId))
    .filter((q) =>
      q.and(
        q.neq(q.field("isDeleted"), true),
        q.eq(q.field("status"), "COMPLETED"),
        q.eq(q.field("commissionPaidAt"), undefined)
      )
    )
    .collect();
  const byUser = new Map<string, { minor: number; saleIds: Id<"sales">[] }>();
  for (const s of sales) {
    // The shared "still owes a commission" rule (convex/utils/commission.ts),
    // so the sweep, the commissions page and the Commission Payable
    // reconciliation cannot disagree about what is outstanding. The two
    // conditions below it are payroll's own additions, not part of that rule.
    if (!isCommissionOwed(s)) continue;
    if (!activeMemberIds.has(s.salespersonId)) continue;
    if (s.saleDate > periodEndMs) continue; // earned after this period
    // SCRUM-693 D1: a deal being unwound is not swept into a run.
    if (await saleHasActiveDealUnwind(ctx, orgId, s._id)) continue;
    // SCRUM-968: a balance sale's commission is held until its customer invoice is settled.
    if (await commissionHeldForUnsettledBalance(ctx, s)) continue;
    const entry = byUser.get(s.salespersonId) ?? { minor: 0, saleIds: [] };
    entry.minor += toMinorUnits(s.commissionAmount, currency);
    entry.saleIds.push(s._id);
    byUser.set(s.salespersonId, entry);
  }
  return byUser;
}

/**
 * Whether an extra deal commission line is still owed through payroll: not
 * removed, not paid, on a live COMPLETED sale that is not being unwound, in the
 * run's currency. The same rule drives the sweep, approval and payment, so the
 * three cannot disagree about what a payslip carries.
 */
export async function isDealLineOwed(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  line: Doc<"dealCommissionLines">,
  currency: string
): Promise<boolean> {
  if (line.orgId !== orgId || line.removedAt !== undefined || line.paidAt !== undefined) return false;
  if (line.currency !== currency || !(line.amountMinor > 0)) return false;
  const sale = await ctx.db.get(line.saleId);
  if (!sale || sale.orgId !== orgId || sale.isDeleted === true || sale.status !== "COMPLETED") return false;
  if (await saleHasActiveDealUnwind(ctx, orgId, sale._id)) return false;
  // SCRUM-968: held while the balance sale's customer invoice is unsettled.
  return !(await commissionHeldForUnsettledBalance(ctx, sale));
}

/**
 * Unpaid extra deal commission lines grouped by employee (active members only),
 * with the same `saleDate <= periodEnd` cutoff as the sale commissions.
 */
export async function collectUnpaidCommissionLines(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  currency: string,
  activeMemberIds: Set<string>,
  periodEndMs: number
): Promise<Map<string, { minor: number; lineIds: Id<"dealCommissionLines">[] }>> {
  const byUser = new Map<string, { minor: number; lineIds: Id<"dealCommissionLines">[] }>();
  for (const memberId of activeMemberIds) {
    const lines = await ctx.db
      .query("dealCommissionLines")
      .withIndex("by_org_employee", (q) => q.eq("orgId", orgId).eq("employeeId", memberId as Id<"users">))
      .collect();
    for (const line of lines) {
      if (!(await isDealLineOwed(ctx, orgId, line, currency))) continue;
      const sale = await ctx.db.get(line.saleId);
      if (!sale || sale.saleDate > periodEndMs) continue;
      const entry = byUser.get(memberId) ?? { minor: 0, lineIds: [] };
      entry.minor += line.amountMinor;
      entry.lineIds.push(line._id);
      byUser.set(memberId, entry);
    }
  }
  return byUser;
}
