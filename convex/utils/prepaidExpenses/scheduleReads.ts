// Handlers of the accountant-facing schedule reads and the failure retry registered in convex/prepaidExpenses.ts.

import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Id } from "../../_generated/dataModel";
import { recognizedDueThroughDateMinor, toYearMonth } from "../expenseAmortization";
import { postedAmortizationByScheduleId } from "../prepaidRecognitionEvents";
import { resolvePrepaidScheduleSource } from "../openingPrepaidBasis";
import { requireTenantAuth } from "../tenancy";
import { PERMISSIONS } from "../permissions";
import { requirePlanFeature as requireFeature } from "../subscriptionFeatures";
import { catchUpPrepaidSchedule } from "./recognition";

export async function retryAmortizationFailureHandler(ctx: MutationCtx, args: { orgId: Id<"organizations">; scheduleId: Id<"prepaidExpenseSchedules"> }) {
  const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
  await requireFeature(ctx, args.orgId, "accounting");

  const schedule = await ctx.db.get(args.scheduleId);
  if (!schedule || schedule.orgId !== args.orgId) {
    throw new ConvexError("Prepaid schedule not found in this organization.");
  }

  const now = Date.now();
  const currentYearMonth = toYearMonth(now);
  const result = await catchUpPrepaidSchedule(ctx, schedule, {
    throughYearMonth: currentYearMonth,
    now,
    systemActorId: user._id,
  });

  // catchUpPrepaidSchedule sets stoppedReason when a source basis blocks
  // recognition — the underlying blocker is
  // still there, so marking every failure resolved here would report success
  // to the accountant while the schedule is still stuck. Only clear the
  // failure records once the loop actually ran clean through the target month.
  if (result.stoppedReason) {
    throw new ConvexError(
      `Retry could not clear the blocker (${result.stoppedReason}). Finance must verify the prepaid asset source before retrying.`
    );
  }

  const unresolved = (
    await ctx.db
      .query("prepaidAmortizationFailures")
      .withIndex("by_schedule", (q) => q.eq("scheduleId", args.scheduleId))
      .collect()
  ).filter((f) => f.resolvedAt === undefined);
  for (const failure of unresolved) {
    await ctx.db.patch(failure._id, { resolvedAt: now });
  }

  return result;
}

export async function listOpenFailuresHandler(ctx: QueryCtx, args: { orgId: Id<"organizations">; scheduleId: Id<"prepaidExpenseSchedules"> }) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
  await requireFeature(ctx, args.orgId, "accounting");

  const rows = await ctx.db
    .query("prepaidAmortizationFailures")
    .withIndex("by_schedule", (q) => q.eq("scheduleId", args.scheduleId))
    .collect();
  return rows
    .filter((r) => r.orgId === args.orgId && r.resolvedAt === undefined)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function listSchedulesHandler(ctx: QueryCtx, args: { orgId: Id<"organizations">; status?: "ACTIVE" | "FULLY_AMORTIZED" | "CANCELLED" }) {
  await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_FINANCE]);
  await requireFeature(ctx, args.orgId, "accounting");

  const rows = await ctx.db
    .query("prepaidExpenseSchedules")
    .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
    .collect();
  const filtered = args.status ? rows.filter((r) => r.status === args.status) : rows;

  // One org-wide pass each for posted GL events, pending/failed outbox
  // entries, and open cron failures — grouped by scheduleId in JS — instead
  // of per-schedule queries, so this stays O(schedules + events) even as a
  // schedule list grows.
  // Posted amortisation is net of any SCRUM-961 reclassification true-up.
  const postedByScheduleId = await postedAmortizationByScheduleId(ctx, args.orgId);

  // Refund/write-off corrections share sourceType + scheduleId with ordinary
  // monthly amortization but are their own eventTypes — routed into their
  // own pendingCorrection/failedCorrection buckets (not the plain
  // pending/failed ones) so a queued or dead-lettered correction is visible
  // to the accountant instead of silently missing from every total, while
  // still never being miscounted as pending/failed amortization.
  const pendingByScheduleId = new Map<string, number>();
  const failedByScheduleId = new Map<string, number>();
  const pendingCorrectionByScheduleId = new Map<string, number>();
  const failedCorrectionByScheduleId = new Map<string, number>();
  for (const status of ["PENDING", "FAILED"] as const) {
    const isPending = status === "PENDING";
    const queued = await ctx.db
      .query("pendingAccountingEvents")
      .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", status))
      .collect();
    for (const entry of queued) {
      if (entry.sourceType !== "prepaidExpenseSchedules" || entry.kind !== "POST") continue;
      const scheduleId = (entry.payload as { scheduleId?: string })?.scheduleId;
      const amountMinor = (entry.payload as { amountMinor?: number })?.amountMinor ?? 0;
      if (!scheduleId) continue;

      if (entry.eventType === "PREPAID_EXPENSE_AMORTIZED") {
        const target = isPending ? pendingByScheduleId : failedByScheduleId;
        target.set(scheduleId, (target.get(scheduleId) ?? 0) + amountMinor);
      } else if (entry.eventType === "PREPAID_EXPENSE_REFUNDED" || entry.eventType === "PREPAID_EXPENSE_WRITTEN_OFF") {
        const target = isPending ? pendingCorrectionByScheduleId : failedCorrectionByScheduleId;
        target.set(scheduleId, (target.get(scheduleId) ?? 0) + amountMinor);
      }
    }
  }

  const openFailures = (
    await ctx.db
      .query("prepaidAmortizationFailures")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .collect()
  ).filter((f) => f.resolvedAt === undefined);
  const failureCountByScheduleId = new Map<string, number>();
  for (const failure of openFailures) {
    const key = failure.scheduleId.toString();
    failureCountByScheduleId.set(key, (failureCountByScheduleId.get(key) ?? 0) + 1);
  }

  const now = Date.now();
  const sorted = filtered.sort((a, b) => b.createdAt - a.createdAt);
  const sources = await Promise.all(sorted.map((s) => resolvePrepaidScheduleSource(ctx, args.orgId, s._id)));
  const expenses = await Promise.all(sources.map((source) => source.kind === "EXPENSE" ? ctx.db.get(source.expenseId) : null));

  return sorted.map((schedule, i) => {
    const key = schedule._id.toString();
    const monthsRecognized = schedule.monthsRecognized ?? 0;
    const expense = expenses[i];
    const source = sources[i];
    return {
      _id: schedule._id,
      expenseId: source.kind === "EXPENSE" ? source.expenseId : undefined,
      expenseTitle: source.kind === "OPENING" ? source.title : expense?.title,
      expenseVendor: expense?.vendor,
      sourceKind: source.kind,
      sourceTitle: source.kind === "UNAVAILABLE" ? null : source.title,
      correctionAllowed: source.kind === "EXPENSE",
      sourceUnavailableReason: source.kind === "UNAVAILABLE" ? source.reason : null,
      currency: schedule.currency,
      totalMinor: schedule.totalMinor,
      recognizedMinor: schedule.recognizedMinor,
      remainingMinor: source.kind === "UNAVAILABLE" ? null : Math.max(schedule.totalMinor - schedule.recognizedMinor, 0),
      dueMinor: source.kind === "UNAVAILABLE" ? null : recognizedDueThroughDateMinor(
        { totalMinor: schedule.totalMinor, termMonths: schedule.termMonths, startYearMonth: schedule.startYearMonth, currency: schedule.currency },
        { recognizedMinor: schedule.recognizedMinor, monthsRecognized: monthsRecognized },
        now
      ),
      postedMinor: postedByScheduleId.get(key) ?? 0,
      pendingMinor: pendingByScheduleId.get(key) ?? 0,
      failedMinor: failedByScheduleId.get(key) ?? 0,
      pendingCorrectionMinor: pendingCorrectionByScheduleId.get(key) ?? 0,
      failedCorrectionMinor: failedCorrectionByScheduleId.get(key) ?? 0,
      openFailureCount: failureCountByScheduleId.get(key) ?? 0,
      termMonths: schedule.termMonths,
      monthsRecognized,
      monthsRemaining: Math.max(schedule.termMonths - monthsRecognized, 0),
      startYearMonth: schedule.startYearMonth,
      lastRecognizedYearMonth: schedule.lastRecognizedYearMonth,
      expenseSystemKey: schedule.expenseSystemKey,
      status: schedule.status,
      createdAt: schedule.createdAt,
    };
  });
}
