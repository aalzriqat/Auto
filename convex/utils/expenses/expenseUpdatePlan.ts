import { ConvexError, type Infer } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { AppErrorCode, throwAppError } from "../errors";
import { getOrgCurrency } from "../../accounting/workflowHooks";
import type { CostBearer } from "../costBearer";
import { normalizePaymentMethod, type paymentMethodValidator } from "../paymentMethods";
import type { expenseCategoryValidator } from "../expenseCategories";
import { requireActiveBankInCurrency } from "../bankAccountGuards";
import { SUPPLIER_ERROR, throwSupplierError } from "../supplierRegistry";
import {
  assertLiveOrgVehicle,
  assertSalaryExpenseAllowed,
  hasExpenseAccountingExposure,
  normalizePrepaidFields,
  requireExistingOrgPayer,
} from "./expenseWriteRules";
import { assertCostBearerAllowed, resolveExpenseParties, type ExpenseParties } from "./supplierBorneCost";

/** The arguments of `expenses.update`, as its validator accepts them. */
export interface ExpenseUpdateArgs {
  orgId: Id<"organizations">;
  expenseId: Id<"expenses">;
  vehicleId?: Id<"vehicles"> | null;
  title?: string;
  amount?: number;
  taxAmount?: number;
  date?: number;
  category?: Infer<typeof expenseCategoryValidator>;
  status?: "PENDING" | "PAID";
  vendor?: string;
  vendorSupplierId?: Id<"suppliers">;
  payerId?: Id<"users"> | null;
  paymentMethod?: Infer<typeof paymentMethodValidator>;
  bankAccountId?: Id<"bankAccounts"> | null;
  notes?: string;
  isPrepaid?: boolean;
  amortizationMonths?: number;
  amortizationStartDate?: number | null;
  costBearer?: CostBearer;
}

/**
 * The refusals and the field patch of an expense edit. Every read and every
 * refusal that precedes the first write of `expenses.update` runs here, in the
 * order the mutation always ran them; the caller then applies `patch` and, when
 * `willMarkPaid`, records the payment. Nothing is written here.
 */
export interface ExpenseUpdatePlan {
  patch: Record<string, unknown>;
  /** PENDING to PAID: a new payment effect the caller must record after the patch. */
  willMarkPaid: boolean;
}

export async function planExpenseUpdate(
  ctx: MutationCtx,
  args: ExpenseUpdateArgs,
  expense: Doc<"expenses">
): Promise<ExpenseUpdatePlan> {
  // Same salary double-booking guard as create, against the EFFECTIVE category:
  // blocks flipping a non-salary expense to SALARIES (which would then post
  // Salaries Expense outside payroll on the PENDING→PAID transition).
  await assertSalaryExpenseAllowed(ctx, args.orgId, args.category ?? expense.category);

  const effectiveAmount = args.amount ?? expense.amount;
  const effectiveTaxAmount = args.taxAmount ?? expense.taxAmount;
  if (effectiveTaxAmount !== undefined && effectiveTaxAmount > effectiveAmount) {
    throw new ConvexError("VAT amount cannot exceed the expense amount.");
  }

  const currentStatus = expense.status ?? "PAID";
  const nextStatus = args.status ?? currentStatus;
  const willMarkPaid = currentStatus === "PENDING" && nextStatus === "PAID";
  const effectiveMethod = normalizePaymentMethod(args.paymentMethod ?? expense.paymentMethod);
  const effectiveBankAccountId = args.bankAccountId === null ? undefined : (args.bankAccountId ?? expense.bankAccountId);
  const bankChoiceChanged = args.bankAccountId !== undefined && effectiveBankAccountId !== expense.bankAccountId;
  const methodChanged = args.paymentMethod !== undefined && effectiveMethod !== normalizePaymentMethod(expense.paymentMethod);
  if (nextStatus === "PAID" && effectiveMethod !== "CASH") {
    // A newly paid bank expense must carry its physical bank before any write.
    // An unchanged PAID replay need not revalidate a bank that may have been
    // deactivated after the original payment was accepted.
    if (willMarkPaid || methodChanged || bankChoiceChanged) {
      await requireActiveBankInCurrency(ctx, {
        orgId: args.orgId,
        bankAccountId: effectiveBankAccountId,
        currency: await getOrgCurrency(ctx, args.orgId),
        missingMessage: "Select the physical bank account used to pay this expense.",
        currencySubject: "expense payment",
        errorCode: AppErrorCode.EXPENSE_BANK_INVALID,
      });
    }
  } else if (effectiveBankAccountId) {
    throwAppError(AppErrorCode.EXPENSE_BANK_INVALID, "A cash or pending expense cannot name a bank account.");
  }
  // SCRUM-389: the bearer decided which account the payment was debited to
  // and whether a recovery was opened. Once PAID it is history, whatever the
  // posting state — a queued post has already frozen it in its payload.
  const currentBearer: CostBearer = expense.costBearer ?? "SHOWROOM";
  const bearerChanges = args.costBearer !== undefined && args.costBearer !== currentBearer;
  if (bearerChanges && currentStatus === "PAID") {
    throw new ConvexError(
      "Who bears a paid expense cannot be changed once it is paid."
    );
  }
  const payeeChanges = args.vendorSupplierId !== undefined && args.vendorSupplierId !== expense.vendorSupplierId;
  const effectiveBearer = args.costBearer ?? currentBearer;
  if (currentBearer === "SUPPLIER" && currentStatus === "PAID" &&
      (payeeChanges || (args.vendor !== undefined && args.vendor !== (expense.vendor ?? "")))) {
    throwSupplierError(SUPPLIER_ERROR.LINK_FROZEN, "The payee of a paid expense cannot be changed.");
  }
  if (effectiveBearer !== "SUPPLIER" && args.vendorSupplierId) {
    throwSupplierError(SUPPLIER_ERROR.ROLE_CONFLICT, "A canonical payee is only used for supplier-borne expenses.");
  }
  const hasAccountingExposure = await hasExpenseAccountingExposure(ctx, args.orgId, args.expenseId);
  const hasSupplierTermsChange =
    (args.vehicleId !== undefined && args.vehicleId !== (expense.vehicleId ?? null)) ||
    (args.title !== undefined && args.title !== expense.title) ||
    (args.amount !== undefined && args.amount !== expense.amount) ||
    (args.taxAmount !== undefined && (args.taxAmount || 0) !== (expense.taxAmount || 0)) ||
    (args.date !== undefined && args.date !== expense.date) ||
    (args.category !== undefined && args.category !== expense.category) ||
    (args.isPrepaid !== undefined && (args.isPrepaid || false) !== (expense.isPrepaid || false)) ||
    (args.amortizationMonths !== undefined && args.amortizationMonths !== expense.amortizationMonths) ||
    (args.amortizationStartDate !== undefined && args.amortizationStartDate !== (expense.amortizationStartDate ?? null)) ||
    bearerChanges;
  const hasMaterialAccountingChange = hasSupplierTermsChange ||
    (args.paymentMethod !== undefined && args.paymentMethod !== expense.paymentMethod) || bankChoiceChanged;
  const validateParties = hasMaterialAccountingChange || args.vehicleId !== undefined || payeeChanges || willMarkPaid;
  if (effectiveBearer === "SUPPLIER" && validateParties && !args.vendorSupplierId) {
    throwSupplierError(SUPPLIER_ERROR.IDENTITY_REQUIRED, "Confirm the service provider before changing this expense.");
  }
  if (willMarkPaid && currentBearer === "SUPPLIER" && !expense.costBearerSupplierId) {
    throwSupplierError(SUPPLIER_ERROR.IDENTITY_UNRESOLVED, "Supplier identity is unresolved for this expense.");
  }
  if (hasAccountingExposure && (hasMaterialAccountingChange || nextStatus !== currentStatus)) {
    throw new ConvexError(
      "Posted expenses are locked. Use a correction or reversal workflow before changing accounting fields."
    );
  }

  // Re-validate the prepaid trio against the post-update effective values so a
  // partial edit (e.g. flipping isPrepaid on without months) can't persist an
  // inconsistent schedule basis. `date` also re-triggers this even though
  // it isn't one of the trio's own fields: moving the expense's date can by
  // itself make an unchanged, already-stored amortizationStartDate invalid
  // (now earlier than the new effective date).
  let normalizedPrepaid: {
    isPrepaid: boolean | undefined;
    amortizationMonths: number | undefined;
    amortizationStartDate: number | undefined;
  } | null = null;
  if (
    args.isPrepaid !== undefined ||
    args.amortizationMonths !== undefined ||
    args.amortizationStartDate !== undefined ||
    args.category !== undefined ||
    args.date !== undefined
  ) {
    normalizedPrepaid = normalizePrepaidFields(
      args.category ?? expense.category,
      args.isPrepaid ?? expense.isPrepaid,
      args.amortizationMonths ?? expense.amortizationMonths,
      args.amortizationStartDate === null ? undefined : (args.amortizationStartDate ?? expense.amortizationStartDate),
      args.date ?? expense.date
    );
  }

  // Metadata never re-resolves historical identities. New exposure and payment do.
  let parties: ExpenseParties | null = null;
  if (validateParties) {
    const vehicle = await assertCostBearerAllowed(ctx, {
      orgId: args.orgId,
      bearer: effectiveBearer,
      vehicleId: args.vehicleId === null ? undefined : (args.vehicleId ?? expense.vehicleId),
      category: args.category ?? expense.category,
      isPrepaid: normalizedPrepaid ? normalizedPrepaid.isPrepaid : expense.isPrepaid,
      taxAmount: effectiveTaxAmount,
      amount: effectiveAmount,
    });
    parties = await resolveExpenseParties(ctx, {
      orgId: args.orgId, bearer: effectiveBearer, vehicle,
      payeeId: args.vendorSupplierId ?? expense.vendorSupplierId,
      previous: expense,
      // Choosing how to pay an accepted obligation does not increase supplier exposure.
      requireActive: hasSupplierTermsChange || payeeChanges || (!willMarkPaid && (methodChanged || bankChoiceChanged)),
    });
  }

  // SCRUM-811: a PENDING to PAID transition posts against the EFFECTIVE vehicle, which is
  // the stored one when this call does not name another. Refuse a foreign, missing or
  // deleted car here, before the first patch, as the argument check below does for a
  // named car. postPaidExpense proves it again as the boundary of last
  // resort. An update that is not a new payment is deliberately not re-validated.
  if (willMarkPaid) {
    const payingVehicleId = args.vehicleId === null ? undefined : (args.vehicleId ?? expense.vehicleId);
    if (payingVehicleId) await assertLiveOrgVehicle(ctx, args.orgId, payingVehicleId);
  }

  const patch: Record<string, unknown> = {};
  if (args.costBearer !== undefined) patch.costBearer = args.costBearer;
  if (parties) Object.assign(patch, parties);
  if (bearerChanges && effectiveBearer === "SHOWROOM") {
    patch.vendorSupplierId = undefined;
    patch.costBearerSupplierId = undefined;
  }

  if (args.vehicleId !== undefined) {
    if (args.vehicleId !== null) {
      await assertLiveOrgVehicle(ctx, args.orgId, args.vehicleId);
    }
    patch.vehicleId = args.vehicleId === null ? undefined : args.vehicleId;
  }

  if (args.title !== undefined) patch.title = args.title;
  if (args.amount !== undefined) patch.amount = args.amount;
  if (args.taxAmount !== undefined) patch.taxAmount = args.taxAmount;
  if (args.date !== undefined) patch.date = args.date;
  if (args.category !== undefined) patch.category = args.category;
  if (args.status !== undefined) patch.status = args.status;
  if (args.vendor !== undefined && effectiveBearer !== "SUPPLIER") patch.vendor = args.vendor;
  if (args.paymentMethod !== undefined) patch.paymentMethod = args.paymentMethod;
  if (args.bankAccountId !== undefined) patch.bankAccountId = effectiveBankAccountId;
  if (args.payerId !== undefined) {
    if (args.payerId !== null) {
      await requireExistingOrgPayer(ctx, args.orgId, args.payerId);
    }
    patch.payerId = args.payerId === null ? undefined : args.payerId;
  }
  if (args.notes !== undefined) patch.notes = args.notes;
  if (normalizedPrepaid) {
    patch.isPrepaid = normalizedPrepaid.isPrepaid;
    patch.amortizationMonths = normalizedPrepaid.amortizationMonths;
    patch.amortizationStartDate = normalizedPrepaid.amortizationStartDate;
  }

  return { patch, willMarkPaid };
}
