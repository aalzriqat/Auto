import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { hookExpensePosted, getOrgCurrency } from "../../accounting/workflowHooks";
import { expenseAccountKeyForCategory } from "../../accounting/postingRules";
import { toMinorUnits } from "../money";
import { normalizePaymentMethod } from "../paymentMethods";
import { CAPITALIZABLE_EXPENSE_CATEGORIES } from "../vehicleCost";
import { assertOpeningVehicleBasis } from "../openingVehicleBasis";
import { assertLiveOrgVehicle } from "./expenseWriteRules";
import { assertCostBearerAllowed, resolveExpenseParties } from "./supplierBorneCost";

type OrgCurrency = Awaited<ReturnType<typeof getOrgCurrency>>;

/**
 * What a paid expense still owes the caller after it has been posted. The two
 * subledger writes below live behind public Convex modules that the import
 * rules keep out of utils (prepaidExpenses, supplierCostRecoveries), so the
 * entry module in convex/expenses.ts performs them, in this order, straight
 * after `postPaidExpense` returns and inside the same transaction.
 */
export interface PaidExpenseFollowUps {
  /**
   * SCRUM-389: the receivable the posting just debited, to be opened as a
   * subledger row the supplier's receipts can be recorded against.
   */
  supplierRecovery: { vehicle: Doc<"vehicles">; currency: OrgCurrency } | null;
  /**
   * Set up the amortization schedule so the Prepaid Expenses asset booked above
   * is released to its expense account ratably (prepaidExpenses.ts). The NET
   * (ex-VAT) minor amount is what was debited to the asset, so that's what
   * amortizes — computed the same way ruleExpensePosted derives its net line.
   */
  prepaidSchedule: {
    orgId: Id<"organizations">;
    expenseId: Id<"expenses">;
    currency: OrgCurrency;
    totalMinor: number;
    termMonths: number;
    expenseSystemKey: ReturnType<typeof expenseAccountKeyForCategory>;
    startDate: number;
  } | null;
}

/**
 * Everything a newly PAID expense does to the books except the two subledger
 * writes in `PaidExpenseFollowUps`: re-prove the stored vehicle and cost
 * bearer, refuse an unposted opening basis, mirror the legacy transaction row,
 * freeze the accounting treatment once, and post EXPENSE_POSTED.
 */
export async function postPaidExpense(
  ctx: MutationCtx,
  args: {
    expense: Doc<"expenses">;
    actorId: Id<"users">;
    idempotencyKey?: string;
  }
): Promise<PaidExpenseFollowUps> {
  // SCRUM-811: the payment boundary. Every route that creates a NEW payment effect
  // (create as PAID, PENDING to PAID) lands here and posts against the vehicle
  // STORED on the expense, which no argument check has seen. Prove it is a live
  // car of this org before any write. Only a new payment reaches this function:
  // replaying, editing or reversing an already-paid expense never does, so a car
  // deleted after the payment cannot block that history from being corrected.
  if (args.expense.vehicleId) {
    await assertLiveOrgVehicle(ctx, args.expense.orgId, args.expense.vehicleId);
  }

  // Before ANY write — see assertCostBearerAllowed.
  const supplierVehicle = await assertCostBearerAllowed(ctx, {
    orgId: args.expense.orgId,
    bearer: args.expense.costBearer,
    vehicleId: args.expense.vehicleId,
    category: args.expense.category,
    isPrepaid: args.expense.isPrepaid,
    taxAmount: args.expense.taxAmount,
    amount: args.expense.amount,
  });

  if (supplierVehicle) {
    await resolveExpenseParties(ctx, {
      orgId: args.expense.orgId, bearer: "SUPPLIER", vehicle: supplierVehicle,
      payeeId: args.expense.vendorSupplierId, previous: args.expense, requireActive: false,
    });
  }

  // A paid recon cost may debit Vehicle Inventory. A tracked imported car has
  // no acquisition event: its opening journal is the sole original cost basis.
  // Refuse the recon before its transaction, treatment, or GL posting until
  // that basis is posted. Later legitimate recon expense/reversal changes the
  // live inventory cost, not the immutable imported purchase price.
  const mayCapitalize = args.expense.vehicleId &&
    (args.expense.accountingTreatment === "CAPITALIZED_INVENTORY" ||
      (args.expense.accountingTreatment === undefined &&
        CAPITALIZABLE_EXPENSE_CATEGORIES.has(args.expense.category) &&
        !(args.expense.isPrepaid === true && (args.expense.amortizationMonths ?? 0) > 0)));
  if (mayCapitalize && args.expense.vehicleId) {
    await assertOpeningVehicleBasis(ctx, args.expense.orgId, args.expense.vehicleId, args.expense.date);
  }

  const existingTx = await ctx.db
    .query("transactions")
    .withIndex("by_org", (q) => q.eq("orgId", args.expense.orgId))
    .filter((q) => q.eq(q.field("expenseId"), args.expense._id))
    .first();

  if (!existingTx) {
    await ctx.db.insert("transactions", {
      orgId: args.expense.orgId,
      type: "OUT",
      amount: args.expense.amount,
      date: args.expense.date,
      category: "EXPENSE",
      description: `Expense: ${args.expense.title} (${args.expense.category})`,
      vehicleId: args.expense.vehicleId,
      expenseId: args.expense._id,
      idempotencyKey: args.idempotencyKey,
      // The P&L reads this row, not the expense — without the bearer here a
      // supplier-borne cost would be counted as COGS.
      costBearer: args.expense.costBearer,
    });
  }

  // Reconditioning costs (repair/maintenance/detailing/transport-in) on a
  // vehicle still in stock capitalize into Vehicle Inventory instead of
  // hitting the P&L immediately — see computeVehicleCapitalizedCost, the
  // single cost basis this must stay consistent with. Sourced vehicles never
  // sit in physical inventory, and a vehicle already SOLD has had its
  // inventory relieved, so both fall back to a normal period expense.
  //
  // Recorded once, permanently, at this exact moment — computeVehicleCapitalizedCost
  // reads this instead of re-deriving it later, so this decision (and the net
  // amount actually capitalized, excluding VAT) can never drift from what the
  // GL actually posted. See the schema comment on expenses.accountingTreatment.
  // A retry (e.g. after the vehicle sells) must NOT re-derive: the GL event
  // below is idempotent and won't re-post, so flipping the treatment here
  // would desync the expense's cost basis from what's already in the ledger.
  // A prepaid expense is a balance-sheet asset amortized over its term — it is
  // never simultaneously capitalized into a vehicle's inventory cost, so prepaid
  // wins and inventory capitalization is skipped for it.
  const isPrepaid = args.expense.isPrepaid === true && (args.expense.amortizationMonths ?? 0) > 0;

  let capitalizeToInventory = args.expense.accountingTreatment === "CAPITALIZED_INVENTORY";
  if (args.expense.accountingTreatment === undefined) {
    if (!isPrepaid && args.expense.vehicleId && CAPITALIZABLE_EXPENSE_CATEGORIES.has(args.expense.category)) {
      const vehicle = await ctx.db.get(args.expense.vehicleId);
      capitalizeToInventory = !!vehicle && vehicle.sourceType !== "SOURCED" && vehicle.status !== "SOLD";
    }

    const netAmount = args.expense.amount - (args.expense.taxAmount ?? 0);
    await ctx.db.patch(args.expense._id, {
      accountingTreatment: capitalizeToInventory ? "CAPITALIZED_INVENTORY" : "PERIOD_EXPENSE",
      capitalizedAmount: capitalizeToInventory ? netAmount : undefined,
    });
  }

  const currency = await getOrgCurrency(ctx, args.expense.orgId);
  await hookExpensePosted(ctx, {
    orgId: args.expense.orgId,
    expenseId: args.expense._id,
    amountMinor: toMinorUnits(args.expense.amount, currency),
    taxMinor: args.expense.taxAmount ? toMinorUnits(args.expense.taxAmount, currency) : undefined,
    currency,
    category: args.expense.category,
    paymentMethod: normalizePaymentMethod(args.expense.paymentMethod),
    bankAccountId: args.expense.bankAccountId,
    actorId: args.actorId,
    occurredAt: args.expense.date,
    vehicleId: args.expense.vehicleId,
    capitalizeToInventory,
    isPrepaid,
    costBearer: args.expense.costBearer,
  });

  let prepaidSchedule: PaidExpenseFollowUps["prepaidSchedule"] = null;
  if (isPrepaid && capitalizeToInventory === false) {
    const amountMinor = toMinorUnits(args.expense.amount, currency);
    const taxMinor = args.expense.taxAmount ? toMinorUnits(args.expense.taxAmount, currency) : 0;
    const netMinor = amountMinor - taxMinor;
    prepaidSchedule = {
      orgId: args.expense.orgId,
      expenseId: args.expense._id,
      currency,
      totalMinor: netMinor,
      termMonths: args.expense.amortizationMonths!,
      expenseSystemKey: expenseAccountKeyForCategory(args.expense.category),
      startDate: args.expense.amortizationStartDate ?? args.expense.date,
    };
  }

  return {
    supplierRecovery: supplierVehicle ? { vehicle: supplierVehicle, currency } : null,
    prepaidSchedule,
  };
}
