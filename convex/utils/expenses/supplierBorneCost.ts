import { ConvexError } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { getOrgCurrency } from "../../accounting/workflowHooks";
import { toMinorUnits, fromMinorUnits } from "../money";
import { supplierBearerRefusal, type CostBearer } from "../costBearer";
import {
  requireResolvedSupplierId,
  requireSupplierSnapshotForCompletion,
  snapshotSupplier,
  SUPPLIER_ERROR,
  throwSupplierError,
  runGuarded,
} from "../supplierRegistry";

// SCRUM-389: who bears an expense. The two reads/refusals that decide whether a
// SUPPLIER may bear it and which canonical supplier rows it is tied to. Plain
// helpers on the caller's ctx, so they run inside the caller's transaction.

/**
 * SCRUM-389 — THE gate for a SUPPLIER cost bearer. Throws unless the cost may
 * be borne by the supplier; a SHOWROOM (or absent) bearer always passes.
 *
 * Called at create, at update and — the one that cannot be skipped — inside
 * `postPaidExpense` before any write, so every route that
 * reaches PAID re-proves it against the vehicle as it is AT PAYMENT. A PENDING
 * supplier cost on a car converted to stock in the meantime is refused there,
 * and because nothing catches the throw the whole mutation — status patch
 * included — rolls back and the expense stays unpaid.
 *
 * The org currency is the only currency an expense can be in (the row carries
 * none), so "org currency" is satisfied by construction; what is checked is
 * that the amount is exactly representable in it, so the recovery's due amount
 * equals the ledger's debit.
 */
export async function assertCostBearerAllowed(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    bearer: CostBearer | undefined;
    vehicleId: Id<"vehicles"> | undefined;
    category: string;
    isPrepaid: boolean | undefined;
    taxAmount: number | undefined;
    amount: number;
  }
): Promise<Doc<"vehicles"> | null> {
  if (args.bearer !== "SUPPLIER") return null;
  const vehicle = args.vehicleId ? await ctx.db.get(args.vehicleId) : null;
  const currency = await getOrgCurrency(ctx, args.orgId);
  const refusal = supplierBearerRefusal({
    orgId: args.orgId,
    vehicle,
    category: args.category,
    isPrepaid: args.isPrepaid,
    taxAmount: args.taxAmount,
    amountRepresentable:
      Number.isFinite(args.amount) &&
      args.amount > 0 &&
      fromMinorUnits(toMinorUnits(args.amount, currency), currency) === args.amount,
  });
  if (refusal) throw new ConvexError(refusal);
  // A name is only a snapshot. Prove the stored canonical link in this org
  // before create/edit/payment can leave any financial state behind.
  if (vehicle) {
    await runGuarded(() => requireResolvedSupplierId(ctx, args.orgId, { supplierId: vehicle.sourcedSupplierId }));
  }
  return vehicle;
}

export interface ExpenseParties {
  vendorSupplierId: Id<"suppliers">;
  vendor: string;
  costBearerSupplierId: Id<"suppliers">;
}

/** Only a selected payee is client authority; the vehicle supplies the bearer. */
export async function resolveExpenseParties(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    bearer: CostBearer | undefined;
    vehicle: Doc<"vehicles"> | null;
    payeeId: Id<"suppliers"> | undefined;
    previous?: Doc<"expenses">;
    requireActive: boolean;
  },
): Promise<ExpenseParties | null> {
  if (args.bearer !== "SUPPLIER") {
    if (args.payeeId && !args.previous) {
      throwSupplierError(SUPPLIER_ERROR.ROLE_CONFLICT, "A canonical payee is only used for supplier-borne expenses.");
    }
    return null;
  }
  return await runGuarded(async () => {
    const bearer = await requireSupplierSnapshotForCompletion(ctx, args.orgId, args.vehicle?.sourcedSupplierId);
    const priorBearer = args.previous?.costBearerSupplierId;
    if (priorBearer && priorBearer !== bearer.supplierId && args.previous?.vehicleId === args.vehicle?._id) {
      throwSupplierError(SUPPLIER_ERROR.IDENTITY_UNRESOLVED, "Supplier identity no longer matches this expense.");
    }
    if (args.requireActive) await snapshotSupplier(ctx, args.orgId, bearer.supplierId);
    if (!args.payeeId) {
      throwSupplierError(SUPPLIER_ERROR.IDENTITY_REQUIRED, "Select the service provider for this expense.");
    }
    const samePayee = args.previous?.vendorSupplierId === args.payeeId;
    let vendor: string;
    if (samePayee && !args.requireActive) {
      await requireSupplierSnapshotForCompletion(ctx, args.orgId, args.payeeId);
      vendor = args.previous?.vendor ?? "";
    } else {
      const payee = await snapshotSupplier(ctx, args.orgId, args.payeeId);
      vendor = samePayee ? (args.previous?.vendor ?? payee.name) : payee.name;
    }
    return { vendorSupplierId: args.payeeId, vendor, costBearerSupplierId: bearer.supplierId };
  });
}
