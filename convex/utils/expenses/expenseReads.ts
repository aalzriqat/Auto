import type { PaginationOptions } from "convex/server";
import type { QueryCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { getOrgCurrency } from "../../accounting/workflowHooks";
import { requireTenantAuth, sameOrgOrNull, createOrgUserReader } from "../tenancy";
import { PERMISSIONS, isSystemOwnerRole } from "../permissions";
import { isShowroomBorne } from "../costBearer";
import { listEligibleBanks } from "../bankAccountGuards";

// The three expense reads. Each is a registered query's whole handler,
// delegated from convex/expenses.ts with the same ctx and args, and each one
// authorizes itself first, so the permission it demands is visible in this
// body.

/** Bank names offered to expense editors; mutation validation remains authoritative. */
export async function listPaymentBankOptionsHandler(ctx: QueryCtx, args: { orgId: Id<"organizations"> }) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_EXPENSES]);
  return await listEligibleBanks(ctx, args.orgId, await getOrgCurrency(ctx, args.orgId));
}

/**
 * Lists all expenses for an organization, optionally filtering by vehicle.
 */
export async function listExpensesHandler(
  ctx: QueryCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId?: Id<"vehicles">;
    paginationOpts: PaginationOptions;
  }
) {
  // SCRUM-902: one car's expenses sum to its landed cost, so that view needs view:cost_price. The shop-wide list does
  // not, but vehicle-linked rows and capitalized amounts are withheld below without cost access.
  const { role } = await requireTenantAuth(
    ctx,
    args.orgId,
    args.vehicleId ? [PERMISSIONS.VIEW_EXPENSES, PERMISSIONS.VIEW_COST_PRICE] : [PERMISSIONS.VIEW_EXPENSES]
  );
  const mayReadCost = isSystemOwnerRole(role) || role.permissions.includes(PERMISSIONS.VIEW_COST_PRICE);

  let pageResult;

  if (args.vehicleId) {
    pageResult = await ctx.db
      .query("expenses")
      .withIndex("by_org_vehicle", (q) =>
        q.eq("orgId", args.orgId).eq("vehicleId", args.vehicleId!)
      )
      .filter((q) => q.neq(q.field("isDeleted"), true)).paginate(args.paginationOpts);
  } else {
    pageResult = await ctx.db
      .query("expenses")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .filter((q) => q.neq(q.field("isDeleted"), true)).paginate(args.paginationOpts);
  }

  // Hydrate vehicle info. SCRUM-811: the vehicle and payer ids are STORED on the row, so each
  // joined document must be proven to belong to this org before any field of it is returned.
  const readOrgUser = createOrgUserReader(ctx, args.orgId);
  const page = await Promise.all(
    pageResult.page.filter(exp => mayReadCost || !exp.vehicleId).map(async (exp) => {
      let vehicle = null;
      if (exp.vehicleId) {
        vehicle = sameOrgOrNull(await ctx.db.get(exp.vehicleId), args.orgId);
      }
      let payerName = null;
      if (exp.payerId) {
        const payer = await readOrgUser(exp.payerId);
        if (payer && "name" in payer) {
          payerName = payer.name;
        }
      }
      // Absent, never zeroed: a zero would read as "added nothing to the car's cost".
      const { capitalizedAmount: _capitalizedAmount, ...withoutCapitalized } = exp;
      return {
        ...(mayReadCost ? exp : withoutCapitalized),
        vehicleSummary: vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model} - ${vehicle.vin}` : null,
        payerName,
        status: exp.status || "PAID", // Default old records to PAID
      };
    })
  );

  return { ...pageResult, page };
}

/**
 * Returns total expenses for a single vehicle — lightweight, no pagination.
 * Used by the sales wizard to show cost breakdown to the salesperson.
 */
export async function totalExpensesByVehicleHandler(
  ctx: QueryCtx,
  args: { orgId: Id<"organizations">; vehicleId: Id<"vehicles"> }
) {
  // SCRUM-902: the per-car total is the car's landed cost (a SCRUM-886 COST field), so it needs view:cost_price too.
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_EXPENSES, PERMISSIONS.VIEW_COST_PRICE]);

  const expenses = await ctx.db
    .query("expenses")
    .withIndex("by_org_vehicle", (q) =>
      q.eq("orgId", args.orgId).eq("vehicleId", args.vehicleId)
    )
    .filter((q) => q.neq(q.field("isDeleted"), true))
    .collect();

  // Shown to the salesperson as the vehicle's cost: a supplier-borne cost is
  // owed back by the supplier and is not the showroom's (SCRUM-389).
  return expenses.filter(isShowroomBorne).reduce((sum, e) => sum + e.amount, 0);
}
