import { v } from "convex/values";
import { query } from "./_generated/server";
import { getOrgCurrency } from "./accounting/workflowHooks";
import { commissionHoldOf } from "./utils/commissionBalanceHold";
import { isCommissionOwed } from "./utils/commission";
import { toMinorUnits } from "./utils/money";
import { PERMISSIONS } from "./utils/permissions";
import { requireTenantAuth } from "./utils/tenancy";

/** Held commissions the page lists at most. A larger set is reported as truncated, never silently shortened. */
const HELD_COMMISSIONS_LIMIT = 200;

/**
 * SCRUM-968 PR 2, Part C: the commissions payroll is holding because the sale's customer invoice is not settled, with the reason.
 *
 * A read only. The decision is `commissionHoldOf`, the same one payroll asks at every step that moves money, so this list names
 * exactly the sales payroll skips and none it pays. It never adds anything to `isCommissionOwed`: the accrual of a held
 * commission is on the ledger, so the Commission Payable reconciliation keeps counting it.
 *
 * Reasons: INVOICE_UNSETTLED (the customer still owes on the invoice) and INVOICE_UNPROVABLE (the invoice cannot be proven, so
 * the hold fails closed). Amounts are minor units of the organization's currency.
 */
export const listHeldCommissions = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const currency = await getOrgCurrency(ctx, args.orgId);
    const rows = await ctx.db
      .query("sales")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      // Bounds the read to sales that ever carried a balance approval; "still owed" is `isCommissionOwed`'s alone, below.
      .filter((q) => q.neq(q.field("cashBalanceApprovalId"), undefined))
      .take(HELD_COMMISSIONS_LIMIT + 1);
    const truncated = rows.length > HELD_COMMISSIONS_LIMIT;
    const held = [];
    for (const sale of rows.slice(0, HELD_COMMISSIONS_LIMIT)) {
      if (!isCommissionOwed(sale)) continue;
      const hold = await commissionHoldOf(ctx, sale);
      if (hold === null) continue;
      const salesperson = await ctx.db.get(sale.salespersonId);
      held.push({
        saleId: sale._id,
        saleDate: sale.saleDate,
        salespersonId: sale.salespersonId,
        salespersonName: salesperson?.name ?? salesperson?.email ?? "Unknown",
        commissionMinor: toMinorUnits(sale.commissionAmount, currency),
        currency,
        reason: hold.reason,
        invoiceOutstandingMinor: hold.outstandingMinor,
      });
    }
    return { held, truncated };
  },
});
