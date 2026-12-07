import { ConvexError, type Infer } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { AppErrorCode, throwAppError } from "../errors";
import { validateInput } from "../validation";
import { CreateExpenseSchema } from "../../validations/expenses";
import { getOrgCurrency } from "../../accounting/workflowHooks";
import type { CostBearer } from "../costBearer";
import { normalizePaymentMethod, type paymentMethodValidator } from "../paymentMethods";
import type { expenseCategoryValidator } from "../expenseCategories";
import { requireActiveBankInCurrency } from "../bankAccountGuards";
import {
  assertLiveOrgVehicle,
  assertSalaryExpenseAllowed,
  normalizePrepaidFields,
  requireExistingOrgPayer,
} from "./expenseWriteRules";
import { assertCostBearerAllowed, resolveExpenseParties } from "./supplierBorneCost";

/** The arguments of `expenses.create`, as its validator accepts them. */
export interface ExpenseCreateArgs {
  orgId: Id<"organizations">;
  vehicleId?: Id<"vehicles">;
  title: string;
  amount: number;
  taxAmount?: number;
  date: number;
  category: Infer<typeof expenseCategoryValidator>;
  status?: "PENDING" | "PAID";
  vendor?: string;
  vendorSupplierId?: Id<"suppliers">;
  payerId?: Id<"users">;
  paymentMethod?: Infer<typeof paymentMethodValidator>;
  bankAccountId?: Id<"bankAccounts">;
  notes?: string;
  isPrepaid?: boolean;
  amortizationMonths?: number;
  amortizationStartDate?: number;
  costBearer?: CostBearer;
  idempotencyKey: string;
}

/** The create arguments after the checks that run before idempotency, with defaults applied. */
export interface PreparedExpenseCreate {
  status: "PENDING" | "PAID";
  paymentMethod: ExpenseCreateArgs["paymentMethod"];
  isPrepaid: boolean | undefined;
  amortizationMonths: number | undefined;
  amortizationStartDate: number | undefined;
}

/**
 * The refusals of `expenses.create` that run before the idempotency wrapper
 * (salary double-booking, payer, VAT, prepaid trio) and the defaults they fix.
 */
export async function prepareExpenseCreate(
  ctx: MutationCtx,
  args: ExpenseCreateArgs
): Promise<PreparedExpenseCreate> {
  await assertSalaryExpenseAllowed(ctx, args.orgId, args.category);
  // A caller-supplied users id, stored and later hydrated into `payer.name` by
  // the expense list — so an unvalidated one discloses a foreign user's
  // identity inside the caller's own org.
  if (args.payerId) {
    await requireExistingOrgPayer(ctx, args.orgId, args.payerId);
  }
  const status = args.status ?? "PAID";
  const paymentMethod = status === "PAID" ? normalizePaymentMethod(args.paymentMethod) : args.paymentMethod;
  if (args.taxAmount !== undefined && args.taxAmount > args.amount) {
    throw new ConvexError("VAT amount cannot exceed the expense amount.");
  }
  const { isPrepaid, amortizationMonths, amortizationStartDate } = normalizePrepaidFields(
    args.category,
    args.isPrepaid,
    args.amortizationMonths,
    args.amortizationStartDate,
    args.date
  );
  return { status, paymentMethod, isPrepaid, amortizationMonths, amortizationStartDate };
}

/** What identifies a replay of `expenses.create`: a reused key with other content is refused. */
export function expenseCreateFingerprint(args: ExpenseCreateArgs, prepared: PreparedExpenseCreate): string {
  const { status, paymentMethod, isPrepaid, amortizationMonths, amortizationStartDate } = prepared;
  return JSON.stringify({
    vehicleId: args.vehicleId ?? null,
    title: args.title,
    amount: args.amount,
    taxAmount: args.taxAmount ?? null,
    date: args.date,
    category: args.category,
    status,
    vendor: args.vendor ?? null,
    ...(args.vendorSupplierId ? { vendorSupplierId: args.vendorSupplierId } : {}),
    payerId: args.payerId ?? null,
    paymentMethod: paymentMethod ?? null,
    ...(args.bankAccountId ? { bankAccountId: args.bankAccountId } : {}),
    notes: args.notes ?? null,
    isPrepaid: isPrepaid ?? null,
    amortizationMonths: amortizationMonths ?? null,
    amortizationStartDate: amortizationStartDate ?? null,
    // SCRUM-389. Hashed only when SUPPLIER: absent and SHOWROOM mean the
    // same thing, and `undefined` is dropped by JSON.stringify, so every
    // fingerprint stored before the bearer existed still matches its own
    // replay while a changed bearer under a reused key is refused.
    costBearer: args.costBearer === "SUPPLIER" ? "SUPPLIER" : undefined,
  });
}

/**
 * The body of the idempotent create up to and including the insert: input
 * validation, bank, vehicle and supplier-bearer refusals, then the row. The
 * caller records the payment (when PAID) and notifies managers afterwards.
 */
export async function insertExpense(
  ctx: MutationCtx,
  args: ExpenseCreateArgs,
  prepared: PreparedExpenseCreate
): Promise<Id<"expenses">> {
  const { status, paymentMethod, isPrepaid, amortizationMonths, amortizationStartDate } = prepared;
  validateInput(CreateExpenseSchema, args);
  if (status !== "PAID" && args.bankAccountId) {
    throwAppError(AppErrorCode.EXPENSE_BANK_INVALID, "Choose a bank account when marking the expense paid.");
  }
  if (status === "PAID" && paymentMethod !== "CASH") {
    await requireActiveBankInCurrency(ctx, {
      orgId: args.orgId,
      bankAccountId: args.bankAccountId,
      currency: await getOrgCurrency(ctx, args.orgId),
      missingMessage: "Select the physical bank account used to pay this expense.",
      currencySubject: "expense payment",
      errorCode: AppErrorCode.EXPENSE_BANK_INVALID,
    });
  } else if (args.bankAccountId) {
    throwAppError(AppErrorCode.EXPENSE_BANK_INVALID, "A cash expense cannot name a bank account.");
  }

  if (args.vehicleId) {
    await assertLiveOrgVehicle(ctx, args.orgId, args.vehicleId);
  }
  // Refused before the insert, so a PENDING supplier cost that could
  // never be paid as one is never recorded. A PAID one is re-proved
  // inside postPaidExpense.
  const supplierVehicle = await assertCostBearerAllowed(ctx, {
    orgId: args.orgId,
    bearer: args.costBearer,
    vehicleId: args.vehicleId,
    category: args.category,
    isPrepaid,
    taxAmount: args.taxAmount,
    amount: args.amount,
  });

  const parties = await resolveExpenseParties(ctx, {
    orgId: args.orgId, bearer: args.costBearer, vehicle: supplierVehicle,
    payeeId: args.vendorSupplierId, requireActive: true,
  });

  return await ctx.db.insert("expenses", {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    title: args.title,
    amount: args.amount,
    taxAmount: args.taxAmount,
    date: args.date,
    category: args.category,
    status,
    idempotencyKey: args.idempotencyKey,
    paymentMethod,
    bankAccountId: args.bankAccountId,
    vendor: parties?.vendor ?? args.vendor,
    vendorSupplierId: parties?.vendorSupplierId,
    costBearerSupplierId: parties?.costBearerSupplierId,
    payerId: args.payerId,
    notes: args.notes,
    isPrepaid,
    amortizationMonths,
    amortizationStartDate,
    costBearer: args.costBearer,
  });
}
