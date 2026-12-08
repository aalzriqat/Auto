// Handlers of the correction doors registered in convex/prepaidExpenses.ts. Each one authorizes itself first.

import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { requireOwnedRow, requireTenantAuth } from "../tenancy";
import { PERMISSIONS, isSystemOwnerRole } from "../permissions";
import { requirePlanFeature } from "../subscriptionFeatures";
import { auditLog } from "../financialAuditWriter";
import { notifyFinanceManagers, notifyUser, getActorName } from "../notifications";
import type { PaymentMethod } from "../paymentMethods";
import { runWithIdempotency } from "../idempotency";
import { listEligibleBanks } from "../bankAccountGuards";
import {
  requireExpenseBackedCorrection,
  requireUsableCorrectionAccountingDate,
  requireSourceExpensePostedForGlCorrection,
  remainingRefundableTaxMinorForSchedule,
  validateCorrectionInputs,
  requireCorrectionRefundBank,
} from "./correctionGuards";
import { applyScheduleCorrection } from "./applyScheduleCorrection";

export async function getRemainingRefundableTaxMinorHandler(ctx: QueryCtx, args: { orgId: Id<"organizations">; scheduleId: Id<"prepaidExpenseSchedules"> }) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
  await requirePlanFeature(ctx, args.orgId, "accounting");

  const schedule = await ctx.db.get(args.scheduleId);
  if (!schedule || schedule.orgId !== args.orgId) {
    throw new ConvexError("Prepaid schedule not found in this organization.");
  }
  if (schedule.kind === "OPENING") return 0;
  return remainingRefundableTaxMinorForSchedule(ctx, schedule);
}

export async function listRefundBankOptionsHandler(ctx: QueryCtx, args: { orgId: Id<"organizations">; scheduleId: Id<"prepaidExpenseSchedules"> }) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
  await requirePlanFeature(ctx, args.orgId, "accounting");
  const schedule = await requireOwnedRow(ctx, args.orgId, "prepaidExpenseSchedules", args.scheduleId, "Prepaid schedule not found in this organization.");
  await requireExpenseBackedCorrection(ctx, schedule);
  return await listEligibleBanks(ctx, args.orgId, schedule.currency);
}

export async function correctScheduleHandler(ctx: MutationCtx, args: {
    orgId: Id<"organizations">;
    scheduleId: Id<"prepaidExpenseSchedules">;
    refundMinor?: number;
    refundTaxMinor?: number;
    refundPaymentMethod?: PaymentMethod;
    refundBankAccountId?: Id<"bankAccounts">;
    writeOffMinor?: number;
    newTermMonths?: number;
    reason: string;
    reference?: string;
    accountingDate?: number;
    idempotencyKey: string;
  }) {
  const { user, role } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
  await requirePlanFeature(ctx, args.orgId, "accounting");

  const reason = args.reason.trim();
  if (!reason) throw new ConvexError("A reason is required for a schedule correction.");
  const scheduleBeforeReplay = await requireOwnedRow(ctx, args.orgId, "prepaidExpenseSchedules", args.scheduleId, "Prepaid schedule not found in this organization.");
  await requireExpenseBackedCorrection(ctx, scheduleBeforeReplay);
  const reference = args.reference?.trim() || undefined;

  const refundMinor = Math.round(args.refundMinor ?? 0);
  const refundTaxMinor = Math.round(args.refundTaxMinor ?? 0);
  const writeOffMinor = Math.round(args.writeOffMinor ?? 0);
  const requiresApproval = writeOffMinor > 0 && !isSystemOwnerRole(role);

  return await runWithIdempotency(
    ctx,
    {
      orgId: args.orgId,
      operation: requiresApproval ? "submitPrepaidCorrectionRequest" : "correctPrepaidSchedule",
      economic: true,
      idempotencyKey: args.idempotencyKey,
      actorId: user._id,
      fingerprint: JSON.stringify({
        scheduleId: args.scheduleId,
        refundMinor,
        refundTaxMinor,
        refundPaymentMethod: refundMinor > 0 ? (args.refundPaymentMethod ?? null) : null,
        ...(args.refundBankAccountId ? { refundBankAccountId: args.refundBankAccountId } : {}),
        writeOffMinor,
        newTermMonths: args.newTermMonths ?? null,
        reason,
        reference: reference ?? null,
        accountingDate: args.accountingDate ?? null,
      }),
    },
    async () => {
      if (!requiresApproval) {
        const correctionId = await applyScheduleCorrection(ctx, {
          orgId: args.orgId,
          scheduleId: args.scheduleId,
          refundMinor,
          refundTaxMinor,
          refundPaymentMethod: args.refundPaymentMethod,
          refundBankAccountId: args.refundBankAccountId,
          writeOffMinor,
          newTermMonths: args.newTermMonths,
          reason,
          reference,
          accountingDate: args.accountingDate,
          actorId: user._id,
        });
        return { status: "APPLIED" as const, correctionId, requestId: null };
      }

      // Same validation the direct path runs, checked up front so the
      // accountant gets immediate feedback instead of a surprise rejection
      // once someone finally reviews the request.
      const schedule = await requireOwnedRow(ctx, args.orgId, "prepaidExpenseSchedules", args.scheduleId, "Prepaid schedule not found in this organization.");
      await requireExpenseBackedCorrection(ctx, schedule);
      if (schedule.status !== "ACTIVE") {
        throw new ConvexError(`Cannot correct a schedule with status "${schedule.status}".`);
      }
      // Vetted against the date this will actually book at — the chosen one if
      // given, else submission time as the earliest it could post.
      // applyScheduleCorrection re-runs both at approval, which can land much
      // later; this is only to fail the accountant fast.
      const submissionNow = Date.now();
      if ((refundMinor > 0 || writeOffMinor > 0) && args.accountingDate !== undefined) {
        await requireUsableCorrectionAccountingDate(ctx, args.orgId, args.accountingDate, submissionNow);
      }
      await requireSourceExpensePostedForGlCorrection(
        ctx,
        schedule,
        { refundMinor, writeOffMinor },
        args.accountingDate ?? submissionNow
      );

      const newTermMonths = args.newTermMonths ?? schedule.termMonths;
      const remainingRefundableTaxMinor =
        refundTaxMinor > 0 ? await remainingRefundableTaxMinorForSchedule(ctx, schedule) : 0;
      validateCorrectionInputs(
        schedule,
        { refundMinor, refundTaxMinor, refundPaymentMethod: args.refundPaymentMethod, writeOffMinor, newTermMonths },
        remainingRefundableTaxMinor
      );
      await requireCorrectionRefundBank(ctx, args.orgId, schedule.currency, {
        refundMinor, refundTaxMinor, refundPaymentMethod: args.refundPaymentMethod,
        refundBankAccountId: args.refundBankAccountId, writeOffMinor, newTermMonths,
      });

      const now = Date.now();
      const requestId = await ctx.db.insert("prepaidCorrectionRequests", {
        orgId: args.orgId,
        scheduleId: args.scheduleId,
        refundMinor,
        refundTaxMinor: refundMinor > 0 ? refundTaxMinor : undefined,
        refundPaymentMethod: refundMinor > 0 ? args.refundPaymentMethod : undefined,
        refundBankAccountId: refundMinor > 0 ? args.refundBankAccountId : undefined,
        writeOffMinor,
        newTermMonths,
        reason,
        reference: refundMinor > 0 ? reference : undefined,
        accountingDate: args.accountingDate,
        status: "PENDING",
        requestedBy: user._id,
        createdAt: now,
      });

      await auditLog(ctx, {
        orgId: args.orgId,
        actorId: user._id,
        actionType: "REQUEST_PREPAID_CORRECTION",
        resourceType: "prepaidCorrectionRequests",
        resourceId: requestId.toString(),
        description: `Requested approval for a prepaid write-off: refund ${refundMinor}, write-off ${writeOffMinor}. Reason: ${reason}`,
      });

      const expense = schedule.kind === "OPENING" ? null : await ctx.db.get(schedule.expenseId);
      const actorName = await getActorName(ctx);
      // Every OTHER MANAGE_FINANCE holder (or the owner) — never the maker
      // themselves, who already knows they just submitted this.
      await notifyFinanceManagers(
        ctx,
        args.orgId,
        "accounting.prepaidCorrectionRequested",
        { actorName, expenseTitle: schedule.kind === "OPENING" ? schedule.title : expense?.title ?? "Prepaid expense", amount: String(writeOffMinor) },
        { excludeUserId: user._id }
      );

      return { status: "PENDING" as const, correctionId: null, requestId };
    }
  );
}

export async function listPendingCorrectionRequestsHandler(ctx: QueryCtx, args: { orgId: Id<"organizations"> }) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
  await requirePlanFeature(ctx, args.orgId, "accounting");

  const requests = await ctx.db
    .query("prepaidCorrectionRequests")
    .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", "PENDING"))
    .collect();

  const enriched = await Promise.all(
    requests.map(async (r) => {
      const schedule = await ctx.db.get(r.scheduleId);
      const expense = schedule && schedule.kind !== "OPENING" ? await ctx.db.get(schedule.expenseId) : null;
      const requester = await ctx.db.get(r.requestedBy);
      return {
        ...r,
        expenseTitle: schedule?.kind === "OPENING" ? schedule.title : expense?.title ?? "Prepaid expense",
        currency: schedule?.currency ?? "USD",
        requestedByName: requester?.name ?? requester?.email ?? "Unknown",
      };
    })
  );
  return enriched.sort((a, b) => b.createdAt - a.createdAt);
}

export async function approveCorrectionRequestHandler(ctx: MutationCtx, args: { orgId: Id<"organizations">; requestId: Id<"prepaidCorrectionRequests">; decisionNote?: string }) {
  const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
  await requirePlanFeature(ctx, args.orgId, "accounting");

  const request = await requireOwnedRow(ctx, args.orgId, "prepaidCorrectionRequests", args.requestId, "Correction request not found in this organization.");
  if (request.status !== "PENDING") {
    throw new ConvexError(`This request has already been ${request.status.toLowerCase()}.`);
  }
  if (request.requestedBy === user._id) {
    throw new ConvexError("You cannot approve your own correction request — ask another finance manager or the owner.");
  }

  const correctionId = await applyScheduleCorrection(ctx, {
    orgId: args.orgId,
    scheduleId: request.scheduleId,
    refundMinor: request.refundMinor,
    refundTaxMinor: request.refundTaxMinor ?? 0,
    refundPaymentMethod: request.refundPaymentMethod,
    refundBankAccountId: request.refundBankAccountId,
    writeOffMinor: request.writeOffMinor,
    newTermMonths: request.newTermMonths,
    reason: request.reason,
    reference: request.reference,
    // The maker's chosen date, not the approver's click — and re-validated
    // inside, since its period can close while the request sits waiting.
    accountingDate: request.accountingDate,
    actorId: request.requestedBy,
  });

  await ctx.db.patch(args.requestId, {
    status: "APPROVED",
    decidedBy: user._id,
    decidedAt: Date.now(),
    decisionNote: args.decisionNote,
  });

  await auditLog(ctx, {
    orgId: args.orgId,
    actorId: user._id,
    actionType: "APPROVE_PREPAID_CORRECTION",
    resourceType: "prepaidCorrectionRequests",
    resourceId: args.requestId.toString(),
    description: `Approved prepaid correction request (write-off ${request.writeOffMinor}). Reason: ${request.reason}`,
  });

  const schedule = await ctx.db.get(request.scheduleId);
  const expense = schedule && schedule.kind !== "OPENING" ? await ctx.db.get(schedule.expenseId) : null;
  await notifyUser(ctx, args.orgId, request.requestedBy, "accounting.prepaidCorrectionDecided", {
    expenseTitle: schedule?.kind === "OPENING" ? schedule.title : expense?.title ?? "Prepaid expense",
    status: "approved",
  });

  return correctionId;
}

export async function rejectCorrectionRequestHandler(ctx: MutationCtx, args: { orgId: Id<"organizations">; requestId: Id<"prepaidCorrectionRequests">; decisionNote?: string }) {
  const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
  await requirePlanFeature(ctx, args.orgId, "accounting");

  const request = await ctx.db.get(args.requestId);
  if (!request || request.orgId !== args.orgId) {
    throw new ConvexError("Correction request not found in this organization.");
  }
  if (request.status !== "PENDING") {
    throw new ConvexError(`This request has already been ${request.status.toLowerCase()}.`);
  }

  await ctx.db.patch(args.requestId, {
    status: "REJECTED",
    decidedBy: user._id,
    decidedAt: Date.now(),
    decisionNote: args.decisionNote,
  });

  await auditLog(ctx, {
    orgId: args.orgId,
    actorId: user._id,
    actionType: "REJECT_PREPAID_CORRECTION",
    resourceType: "prepaidCorrectionRequests",
    resourceId: args.requestId.toString(),
    description: `Rejected prepaid correction request (write-off ${request.writeOffMinor}). Reason: ${request.reason}`,
  });

  if (request.requestedBy !== user._id) {
    const schedule = await ctx.db.get(request.scheduleId);
    const expense = schedule && schedule.kind !== "OPENING" ? await ctx.db.get(schedule.expenseId) : null;
    await notifyUser(ctx, args.orgId, request.requestedBy, "accounting.prepaidCorrectionDecided", {
      expenseTitle: schedule?.kind === "OPENING" ? schedule.title : expense?.title ?? "Prepaid expense",
      status: "rejected",
    });
  }
}

export async function listCorrectionsHandler(ctx: QueryCtx, args: { orgId: Id<"organizations">; scheduleId: Id<"prepaidExpenseSchedules"> }) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
  await requirePlanFeature(ctx, args.orgId, "accounting");

  const rows = await ctx.db
    .query("prepaidScheduleCorrections")
    .withIndex("by_schedule", (q) => q.eq("scheduleId", args.scheduleId))
    .collect();
  return rows.filter((r) => r.orgId === args.orgId).sort((a, b) => b.createdAt - a.createdAt);
}
