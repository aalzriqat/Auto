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
  returns: v.object({
    held: v.array(v.object({
      saleId: v.id("sales"),
      saleDate: v.number(),
      salespersonId: v.id("users"),
      salespersonName: v.string(),
      commissionMinor: v.number(),
      currency: v.string(),
      reason: v.union(v.literal("INVOICE_UNSETTLED"), v.literal("INVOICE_UNPROVABLE")),
      invoiceOutstandingMinor: v.union(v.number(), v.null()),
    })),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const currency = await getOrgCurrency(ctx, args.orgId);
    // Bounds the read to approvals of this organization (indexed); only a CONSUMED one names a sale that closed on a balance.
    // "Still owed" is `isCommissionOwed`'s alone, below. No query filter and no new index: the status is read from the row.
    const approvals = await ctx.db
      .query("cashSaleBalanceApprovals")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .take(HELD_COMMISSIONS_LIMIT + 1);
    const truncated = approvals.length > HELD_COMMISSIONS_LIMIT;
    const held = [];
    for (const approval of approvals.slice(0, HELD_COMMISSIONS_LIMIT)) {
      if (approval.status !== "CONSUMED" || approval.consumedBySaleId === undefined) continue;
      const sale = await ctx.db.get(approval.consumedBySaleId);
      if (!sale || sale.orgId !== args.orgId || sale.cashBalanceApprovalId !== approval._id) continue;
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
