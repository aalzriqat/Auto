// The one choke point that applies a schedule correction: direct apply and approval both land here.

import { ConvexError } from "convex/values";
import type { MutationCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { hookPrepaidExpenseRefunded, hookPrepaidExpenseWrittenOff } from "../../accounting/workflowHooks";
import { requireOwnedRow } from "../tenancy";
import { auditLog } from "../financialAuditWriter";
import type { PaymentMethod } from "../paymentMethods";
import {
  requireExpenseBackedCorrection,
  requireUsableCorrectionAccountingDate,
  requireSourceExpensePostedForGlCorrection,
  remainingRefundableTaxMinorForSchedule,
  validateCorrectionInputs,
  requireCorrectionRefundBank,
} from "./correctionGuards";

/**
 * The core of a schedule correction — validates against the schedule's
 * CURRENT state (never trusts a caller's earlier read, since a maker-checker
 * approval can apply long after the request was validated at submission
 * time) and applies it: correction row, schedule patch, GL hooks, audit log.
 * Shared by correctSchedule's direct-apply path and approveCorrectionRequest,
 * so both follow byte-identical business rules and GL posting.
 */
export async function applyScheduleCorrection(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    scheduleId: Id<"prepaidExpenseSchedules">;
    refundMinor: number;
    refundTaxMinor: number;
    refundPaymentMethod?: PaymentMethod;
    refundBankAccountId?: Id<"bankAccounts">;
    writeOffMinor: number;
    newTermMonths: number | undefined;
    reason: string;
    reference: string | undefined;
    /** Accountant-chosen date for the correction's GL entries; omitted = book at now. */
    accountingDate?: number;
    actorId: Id<"users">;
  }
): Promise<Id<"prepaidScheduleCorrections">> {
  const schedule = await requireOwnedRow(ctx, args.orgId, "prepaidExpenseSchedules", args.scheduleId, "Prepaid schedule not found in this organization.");
  await requireExpenseBackedCorrection(ctx, schedule);
  if (schedule.status !== "ACTIVE") {
    throw new ConvexError(`Cannot correct a schedule with status "${schedule.status}".`);
  }

  // The one date this correction happens on: handed to the guard and then used
  // verbatim for the correction row and its GL entries, so the date the guard
  // vets is the date that actually posts. Reading the clock again lower down
  // would let the two drift apart and reopen the ordering hole the guard closes.
  // `now` stays the wall clock — when the row was written — while accountingDate
  // is when the books say it happened; a late-entered credit note separates them.
  const now = Date.now();
  const postsToGl = args.refundMinor > 0 || args.writeOffMinor > 0;
  const accountingDate = args.accountingDate ?? now;
  if (postsToGl && args.accountingDate !== undefined) {
    // Re-validated here, not just at submission: an approval can land after the
    // period the maker chose has closed.
    await requireUsableCorrectionAccountingDate(ctx, args.orgId, args.accountingDate, now);
  }

  // Re-checked here rather than only at submission: this is the single choke
  // point both the direct path and approveCorrectionRequest go through, and an
  // approval can land long after the request, by which time the source expense
  // may still be unposted — or still be dated ahead of the approval.
  await requireSourceExpensePostedForGlCorrection(
    ctx,
    schedule,
    { refundMinor: args.refundMinor, writeOffMinor: args.writeOffMinor },
    accountingDate
  );

  const newTermMonths = args.newTermMonths ?? schedule.termMonths;
  const remainingRefundableTaxMinor =
    args.refundTaxMinor > 0 ? await remainingRefundableTaxMinorForSchedule(ctx, schedule) : 0;
  validateCorrectionInputs(
    schedule,
    {
      refundMinor: args.refundMinor,
      refundTaxMinor: args.refundTaxMinor,
      refundPaymentMethod: args.refundPaymentMethod,
      refundBankAccountId: args.refundBankAccountId,
      writeOffMinor: args.writeOffMinor,
      newTermMonths,
    },
    remainingRefundableTaxMinor
  );
  await requireCorrectionRefundBank(ctx, args.orgId, schedule.currency, {
    refundMinor: args.refundMinor, refundTaxMinor: args.refundTaxMinor,
    refundPaymentMethod: args.refundPaymentMethod, refundBankAccountId: args.refundBankAccountId,
    writeOffMinor: args.writeOffMinor, newTermMonths,
  });

  const correctionId = await ctx.db.insert("prepaidScheduleCorrections", {
    orgId: args.orgId,
    scheduleId: args.scheduleId,
    refundMinor: args.refundMinor,
    refundTaxMinor: args.refundMinor > 0 ? args.refundTaxMinor : undefined,
    refundPaymentMethod: args.refundMinor > 0 ? args.refundPaymentMethod : undefined,
    refundBankAccountId: args.refundMinor > 0 ? args.refundBankAccountId : undefined,
    writeOffMinor: args.writeOffMinor,
    previousTermMonths: schedule.termMonths,
    newTermMonths,
    reason: args.reason,
    reference: args.refundMinor > 0 ? args.reference : undefined,
    accountingDate: postsToGl && args.accountingDate !== undefined ? args.accountingDate : undefined,
    actorId: args.actorId,
    createdAt: now,
  });

  const newTotalMinor = schedule.totalMinor - args.refundMinor - args.writeOffMinor;
  await ctx.db.patch(args.scheduleId, {
    totalMinor: newTotalMinor,
    termMonths: newTermMonths,
    status: newTotalMinor <= schedule.recognizedMinor ? "CANCELLED" : "ACTIVE",
  });

  if (args.refundMinor > 0) {
    await hookPrepaidExpenseRefunded(ctx, {
      orgId: args.orgId,
      scheduleId: args.scheduleId,
      correctionId,
      amountMinor: args.refundMinor,
      taxMinor: args.refundTaxMinor > 0 ? args.refundTaxMinor : undefined,
      currency: schedule.currency,
      paymentMethod: args.refundPaymentMethod,
      bankAccountId: args.refundBankAccountId,
      actorId: args.actorId,
      occurredAt: accountingDate,
    });
  }
  if (args.writeOffMinor > 0) {
    await hookPrepaidExpenseWrittenOff(ctx, {
      orgId: args.orgId,
      scheduleId: args.scheduleId,
      correctionId,
      amountMinor: args.writeOffMinor,
      currency: schedule.currency,
      expenseSystemKey: schedule.expenseSystemKey,
      actorId: args.actorId,
      occurredAt: accountingDate,
    });
  }

  const vatSuffix = args.refundTaxMinor > 0 ? ` (+${args.refundTaxMinor} VAT)` : "";
  const referenceSuffix = args.reference ? `, ref ${args.reference}` : "";
  // A backdated correction is exactly the kind an auditor asks about, so the
  // chosen date goes in the trail next to who chose it — a row whose GL sits in
  // a month its createdAt doesn't mention is otherwise unexplainable later.
  const datedSuffix =
    postsToGl && args.accountingDate !== undefined
      ? `, booked ${new Date(args.accountingDate).toISOString().slice(0, 10)}`
      : "";
  await auditLog(ctx, {
    orgId: args.orgId,
    actorId: args.actorId,
    actionType: "CORRECT_PREPAID_SCHEDULE",
    resourceType: "prepaidExpenseSchedules",
    resourceId: args.scheduleId.toString(),
    description: `Corrected prepaid schedule: refund ${args.refundMinor}${vatSuffix}, write-off ${args.writeOffMinor}, term ${schedule.termMonths} -> ${newTermMonths}${referenceSuffix}${datedSuffix}. Reason: ${args.reason}`,
  });

  return correctionId;
}
