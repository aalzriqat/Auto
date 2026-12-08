/**
 * prepaidExpenses.ts
 *
 * A PREPAID expense (e.g. 12 months of insurance paid up front) is capitalized
 * in full to the Prepaid Expenses asset when paid (ruleExpensePosted), then
 * released to its operating-expense account ratably over its term. One row per
 * prepaid expense in prepaidExpenseSchedules. Recognition is driven by the
 * monthly prepaid-expense-amortization cron (crons.ts) — which mirrors the
 * fixed-asset depreciation and F&I-commission recognition crons exactly — or
 * by an accountant explicitly running it early via runAmortizationNow.
 *
 * The schedule is CALENDAR-aligned, not counter-based: each run recognizes
 * everything due *through* its calendar month, computed from the same
 * authoritative integer schedule (recognizedThroughMonthsMinor) the operational
 * P&L report uses. So after a run has processed month M, the schedule has
 * recognized exactly what reports.ts shows as of the end of month M. Catch-up
 * (a missed cron month) and idempotency (a re-run of the same month) both fall
 * out of the "recognize the delta up to this month" math in catchUpPrepaidSchedule.
 *
 * NOTE: schedule.recognizedMinor is bumped as soon as a month is recognized,
 * before the GL posting hook runs — the hook itself may enqueue to the outbox
 * instead of posting immediately (no open period). So recognizedMinor is the
 * authoritative "should be recognized" figure, not proof the GL has actually
 * posted it; scheduleView's postedMinor/pendingMinor/failedMinor (queried from
 * accountingEvents/pendingAccountingEvents) are what distinguish the two for
 * the accountant-facing status.
 */
// ⚠️ SCRUM-302 — imported FIRST, deliberately. `utils/orgLifecycle` and
// `utils/webhookLog` are leaves: neither imports anything from this
// application. Appended at the END of an import block, the binding was
// still uninitialized when a module cycle re-entered this file mid-init
// (`Cannot access '__vite_ssr_import_9__' before initialization`, thrown
// from enqueuePendingPost under full-suite ordering only). A leaf with no
// app edges is safe to initialize before anything that can participate in
// a cycle, so it goes above every local import.
import { orgEconomicLifecycleBlock } from "./utils/orgLifecycle";
import { v, ConvexError } from "convex/values";
import { internalQuery, query, action } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import { Id, Doc } from "./_generated/dataModel";
import { toYearMonth } from "./utils/expenseAmortization";
import { requireTenantAuth } from "./utils/tenancy";
import { PERMISSIONS } from "./utils/permissions";
import { requireFeature } from "./subscriptions";
import { notifyFinanceManagers } from "./utils/notifications";
import { paymentMethodValidator } from "./utils/paymentMethods";
import { drainEntries, reviveFailedEntry } from "./accountingOutbox";
import { amortizeScheduleForMonth, catchUpPrepaidSchedule } from "./utils/prepaidExpenses/recognition";
import {
  getRemainingRefundableTaxMinorHandler,
  listRefundBankOptionsHandler,
  correctScheduleHandler,
  listPendingCorrectionRequestsHandler,
  approveCorrectionRequestHandler,
  rejectCorrectionRequestHandler,
  listCorrectionsHandler,
} from "./utils/prepaidExpenses/correctionHandlers";
import {
  retryAmortizationFailureHandler,
  listOpenFailuresHandler,
  listSchedulesHandler,
} from "./utils/prepaidExpenses/scheduleReads";

// ─── Monthly recognition (cron + manual trigger share this) ──────────────────

/** Not org-scoped: the monthly cron runs across every tenant, same as listActiveDeferralsForRecognition. */
export const listActivePrepaidSchedulesForRecognition = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    numItems: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("prepaidExpenseSchedules")
      .withIndex("by_status", (q) => q.eq("status", "ACTIVE"))
      .paginate({ cursor: args.cursor ?? null, numItems: args.numItems ?? 200 });
  },
});

export const amortizePrepaidExpenseForMonth = internalMutation({
  args: {
    orgId: v.id("organizations"),
    scheduleId: v.id("prepaidExpenseSchedules"),
    yearMonth: v.string(),
    occurredAt: v.number(),
    systemActorId: v.id("users"),
  },
  handler: amortizeScheduleForMonth,
});

/**
 * Cron-facing: catches up a single schedule (by id) through the given month —
 * one mutation call per schedule instead of one per schedule-month, since the
 * whole catch-up loop now runs inside a single transaction. Called from
 * crons.ts's ActionCtx via ctx.runMutation.
 */
export const catchUpScheduleMutation = internalMutation({
  args: {
    orgId: v.id("organizations"),
    scheduleId: v.id("prepaidExpenseSchedules"),
    throughYearMonth: v.string(),
    now: v.number(),
    systemActorId: v.id("users"),
  },
  handler: async (ctx, args) => {
    // ⚠️ SCRUM-302 — see the identical note in `fixedAssets.depreciateAssetForMonth`.
    // Classified before anything else so a blocked organization is a counted
    // skip in a cross-org cron batch, never a throw that poisons the batch.
    const lifecycle = await orgEconomicLifecycleBlock(ctx, args.orgId);
    if (lifecycle) return { monthsPosted: 0, stoppedReason: "org_lifecycle_blocked" };

    const schedule = await ctx.db.get(args.scheduleId);
    if (!schedule || schedule.orgId !== args.orgId) return { monthsPosted: 0, stoppedReason: "not_found" };
    return catchUpPrepaidSchedule(ctx, schedule, {
      throughYearMonth: args.throughYearMonth,
      now: args.now,
      systemActorId: args.systemActorId,
    });
  },
});

// ─── Per-schedule cron failure tracking (item: accountant alerts + retry) ────

/**
 * Records one schedule's cron catch-up failure (the cron's own try/catch
 * previously only incremented an aggregate counter, discarding which
 * schedule/org/error caused it) and alerts the org owner in-app. Called from
 * crons.ts's catch block via ctx.runMutation, since an ActionCtx can't touch
 * ctx.db directly.
 */
export const recordAmortizationFailure = internalMutation({
  args: {
    orgId: v.id("organizations"),
    scheduleId: v.id("prepaidExpenseSchedules"),
    yearMonth: v.string(),
    errorMessage: v.string(),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("prepaidAmortizationFailures", {
      orgId: args.orgId,
      scheduleId: args.scheduleId,
      yearMonth: args.yearMonth,
      errorMessage: args.errorMessage,
      createdAt: Date.now(),
    });
    const schedule = await ctx.db.get(args.scheduleId);
    const expense = schedule && schedule.kind !== "OPENING" ? await ctx.db.get(schedule.expenseId) : null;
    await notifyFinanceManagers(ctx, args.orgId, "accounting.prepaidAmortizationFailed", {
      expenseTitle: schedule?.kind === "OPENING" ? schedule.title : expense?.title ?? "Prepaid expense",
      yearMonth: args.yearMonth,
      errorMessage: args.errorMessage,
    });
  },
});

/**
 * Accountant-facing safe retry for a schedule with unresolved cron failures —
 * re-runs the same catchUpPrepaidSchedule logic through the current month and,
 * on success, marks every unresolved failure record for this schedule resolved.
 */
export const retryAmortizationFailure = mutation({
  args: { orgId: v.id("organizations"), scheduleId: v.id("prepaidExpenseSchedules") },
  handler: async (ctx, args) => retryAmortizationFailureHandler(ctx, args),
});

// ─── Accountant-triggered manual run (item: no longer cron-only) ─────────────

/**
 * Auth + the org's ACTIVE schedule list for the manual run action below —
 * split out because an action can't touch ctx.db directly, and doing the
 * auth/feature check here (not in the action) means it runs inside a real
 * query/mutation context, matching how every other tenant-auth check in this
 * codebase works.
 */
export const listActiveForManualRun = internalQuery({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");

    const schedules = await ctx.db
      .query("prepaidExpenseSchedules")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .filter((q) => q.eq(q.field("status"), "ACTIVE"))
      .collect();
    const expenses = await Promise.all(schedules.map((s) => s.kind === "OPENING" ? null : ctx.db.get(s.expenseId)));

    return {
      userId: user._id,
      schedules: schedules.map((s, i) => ({
        id: s._id,
        expenseTitle: s.kind === "OPENING" ? s.title : expenses[i]?.title ?? "Prepaid expense",
      })),
    };
  },
});

/**
 * Runs prepaid amortization immediately for every ACTIVE schedule in one org,
 * instead of waiting for the 1st-of-month cron. The accountant, not a
 * background job impersonating the owner, is the actor on every posting.
 *
 * An action orchestrating one mutation call per schedule — same shape as the
 * cron (crons.ts's runPrepaidExpenseAmortization) — so one schedule's failure
 * can no longer roll back or block every other schedule in the org, the way a
 * single all-schedules mutation would (a throw inside a Convex mutation rolls
 * back every write in that call, per feedback_convex_mutation_atomicity).
 * Every failure is persisted to the same prepaidAmortizationFailures table the
 * cron uses, so retry (retryAmortizationFailure) and the accountant-facing
 * failure badge work identically regardless of which path caused the failure.
 */
export const runAmortizationNow = action({
  args: { orgId: v.id("organizations") },
  handler: async (
    ctx,
    args
  ): Promise<{
    posted: Array<{ scheduleId: Id<"prepaidExpenseSchedules">; title: string; monthsPosted: number }>;
    blocked: Array<{ scheduleId: Id<"prepaidExpenseSchedules">; title: string; reason: string }>;
    failed: Array<{ scheduleId: Id<"prepaidExpenseSchedules">; title: string; error: string }>;
    upToDateCount: number;
    scheduleCount: number;
  }> => {
    const { userId, schedules } = await ctx.runQuery(internal.prepaidExpenses.listActiveForManualRun, {
      orgId: args.orgId,
    });

    const now = Date.now();
    const currentYearMonth = toYearMonth(now);

    const posted: Array<{ scheduleId: Id<"prepaidExpenseSchedules">; title: string; monthsPosted: number }> = [];
    const blocked: Array<{ scheduleId: Id<"prepaidExpenseSchedules">; title: string; reason: string }> = [];
    const failed: Array<{ scheduleId: Id<"prepaidExpenseSchedules">; title: string; error: string }> = [];
    let upToDateCount = 0;

    for (const schedule of schedules) {
      try {
        const result = await ctx.runMutation(internal.prepaidExpenses.catchUpScheduleMutation, {
          orgId: args.orgId,
          scheduleId: schedule.id,
          throughYearMonth: currentYearMonth,
          now,
          systemActorId: userId,
        });
        if (result.stoppedReason) {
          blocked.push({ scheduleId: schedule.id, title: schedule.expenseTitle, reason: result.stoppedReason });
        } else if (result.monthsPosted > 0) {
          posted.push({ scheduleId: schedule.id, title: schedule.expenseTitle, monthsPosted: result.monthsPosted });
        } else {
          upToDateCount++;
        }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        failed.push({ scheduleId: schedule.id, title: schedule.expenseTitle, error: errorMessage });
        await ctx.runMutation(internal.prepaidExpenses.recordAmortizationFailure, {
          orgId: args.orgId,
          scheduleId: schedule.id,
          yearMonth: currentYearMonth,
          errorMessage,
        });
      }
    }

    return { posted, blocked, failed, upToDateCount, scheduleCount: schedules.length };
  },
});

// ─── Schedule-scoped redrive (item: full GL-status visibility) ───────────────

/**
 * Re-drives just ONE schedule's own PENDING/FAILED outbox rows (amortization
 * months and/or corrections) — the accountant-facing counterpart to the
 * cron/period-open re-drive, for a schedule stuck behind a since-resolved
 * blocker (chart just initialized, period just reopened) without waiting for
 * the next org-wide drain. Shares accountingOutbox.drainEntries with
 * the org-wide sweep, so dispatch/retry/dead-letter behavior is identical.
 */
export const redriveScheduleEvents = mutation({
  args: { orgId: v.id("organizations"), scheduleId: v.id("prepaidExpenseSchedules") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_FINANCE]);
    await requireFeature(ctx, args.orgId, "accounting");

    const schedule = await ctx.db.get(args.scheduleId);
    if (!schedule || schedule.orgId !== args.orgId) {
      throw new ConvexError("Prepaid schedule not found in this organization.");
    }

    const scheduleKey = args.scheduleId.toString();
    const sourceKey = schedule.kind === "OPENING" ? null : `expense_posted_${schedule.expenseId}`;
    const scheduleRows: Doc<"pendingAccountingEvents">[] = [];
    // The schedule's own asset debit. It is sourceType "expenses", not
    // "prepaidExpenseSchedules", so a schedule-scoped sweep that filters on
    // sourceType alone can never see it — leaving this button able to post the
    // schedule's credits while the debit they depend on stays queued forever,
    // which is precisely the state it is meant to rescue the accountant from.
    let sourceRow: Doc<"pendingAccountingEvents"> | null = null;
    for (const status of ["PENDING", "FAILED"] as const) {
      const rows = await ctx.db
        .query("pendingAccountingEvents")
        .withIndex("by_org_status", (q) => q.eq("orgId", args.orgId).eq("status", status))
        .collect();
      for (const row of rows) {
        if (sourceKey !== null && row.kind === "POST" && row.idempotencyKey === sourceKey) {
          sourceRow = row;
          continue;
        }
        if (row.sourceType !== "prepaidExpenseSchedules") continue;
        if ((row.payload as { scheduleId?: string })?.scheduleId !== scheduleKey) continue;
        scheduleRows.push(row);
      }
    }

    // Source debit first: the schedule's own entries are guarded against
    // posting ahead of it (prepaidSourceLedger.ts), so draining them in the
    // other order would hold every one of them and the button would report
    // doing nothing on the very schedule it just unblocked.
    const matches = sourceRow ? [sourceRow, ...scheduleRows] : scheduleRows;

    // A dead-lettered row's attempts counter is already at/above the retry
    // threshold, so it must be revived before it can be dispatched again.
    //
    // ⚠️ THE REVIVAL IS PERSISTED, NOT CLONED (SCRUM-222 §3.5.1). This used to
    // map `matches` into in-memory copies carrying `attempts: 0` and hand those
    // to `drainEntries`. That worked only while posting was inline and read the
    // object it was handed. The worker now re-reads the STORED row by id, so an
    // in-memory reset would be invisible: the row would stay FAILED, dispatch
    // would skip it, and this button would report success having done nothing
    // — on the very schedule the accountant is trying to rescue.
    let revived = 0;
    for (const row of matches) {
      if (await reviveFailedEntry(ctx, row)) revived += 1;
    }

    // Re-read: `matches` was captured before the revivals above, so dispatching
    // from it would test the pre-revival status.
    const stored: Doc<"pendingAccountingEvents">[] = [];
    for (const row of matches) {
      const fresh = await ctx.db.get(row._id);
      if (fresh) stored.push(fresh);
    }

    // ⚠️ REPORTS WHAT WAS QUEUED, NOT WHAT WAS POSTED. Posting is asynchronous
    // now, so this transaction cannot know how many rows posted; saying so
    // would be a false success on a money path.
    //
    // ⚠️ AND IT DISTINGUISHES "NOTHING TO DO" FROM "ALREADY DOING IT" (owner
    // ruling c17375). `alreadyInFlight` counts this schedule's rows that a
    // worker is posting right now. Folding those into a zero made the button
    // answer "nothing queued for this schedule" on the very schedule it was
    // actively posting — so the caller gets all three states and does not have
    // to infer one from the schedule's own totals.
    //
    // SCRUM-807: this is an operator's redrive, so rows parked for a missing or
    // unopened period are RELEASED and claimed (and counted in `scheduled`). That is
    // the recovery for a period whose own wake never ran; the worker re-proves the
    // period and re-parks a row whose period is still missing, burning no attempt.
    const { scheduled, alreadyInFlight } = await drainEntries(ctx, stored, { releaseParked: true });
    return { revived, scheduled, alreadyInFlight };
  },
});

/** Read-only counterpart of remainingRefundableTaxMinorForSchedule, for the correction dialog's helper text. */
export const getRemainingRefundableTaxMinor = query({
  args: { orgId: v.id("organizations"), scheduleId: v.id("prepaidExpenseSchedules") },
  handler: async (ctx, args) => getRemainingRefundableTaxMinorHandler(ctx, args),
});

/**
 * The only way to adjust an ACTIVE schedule short of a full expense reversal.
 * `refundMinor` (cash/bank refund for the unused portion) and `writeOffMinor`
 * (non-refundable unused portion expensed immediately) can be combined — e.g.
 * an early cancellation where some months are a non-refundable penalty and the
 * rest is refunded. Both are capped by the schedule's current unrecognized
 * remainder, since only that portion is still sitting in the Prepaid Expenses
 * asset. `newTermMonths`, if given, can shorten the remaining term no further
 * than what's already been recognized (can't retroactively invalidate posted
 * months) or extend it freely.
 *
 * Maker-checker: a non-owner's write-off (asset -> P&L, the highest-risk
 * correction shape) doesn't apply immediately — it creates a
 * prepaidCorrectionRequests row for another MANAGE_FINANCE holder or the
 * owner to approve/reject (see approveCorrectionRequest). Owner submissions
 * and refund-only/term-only corrections (no write-off) always apply directly.
 */
export const listRefundBankOptions = query({
  args: { orgId: v.id("organizations"), scheduleId: v.id("prepaidExpenseSchedules") },
  handler: async (ctx, args) => listRefundBankOptionsHandler(ctx, args),
});

export const correctSchedule = mutation({
  args: {
    orgId: v.id("organizations"),
    scheduleId: v.id("prepaidExpenseSchedules"),
    refundMinor: v.optional(v.number()),
    refundTaxMinor: v.optional(v.number()),
    refundPaymentMethod: v.optional(paymentMethodValidator),
    refundBankAccountId: v.optional(v.id("bankAccounts")),
    writeOffMinor: v.optional(v.number()),
    newTermMonths: v.optional(v.number()),
    reason: v.string(),
    reference: v.optional(v.string()), // vendor credit-note / reference number, refund only
    // When the correction actually happened, if that isn't today — a credit note
    // received 30 June and entered 3 July belongs in June. Omitted = book now.
    accountingDate: v.optional(v.number()),
    // A double-click, dialog re-submit, or client retry must not create two
    // corrections (two refunds, two write-offs) for what the accountant only
    // intended once — same idempotency discipline expenses.create already
    // uses. The dialog mints one fresh key per open, so a retry within one
    // open replays safely and a second, deliberate open gets a new key.
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => correctScheduleHandler(ctx, args),
});

/** Every PENDING correction request for the org, newest first, enriched for the approval panel. */
export const listPendingCorrectionRequests = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => listPendingCorrectionRequestsHandler(ctx, args),
});

/**
 * Approves a PENDING correction request and applies it — re-validated
 * against the schedule's CURRENT state (balances may have moved while the
 * request sat pending), attributed on the GL/audit trail to the original
 * requester (the approver's decision is its own record on the request row).
 * The maker can never approve their own request.
 */
export const approveCorrectionRequest = mutation({
  args: { orgId: v.id("organizations"), requestId: v.id("prepaidCorrectionRequests"), decisionNote: v.optional(v.string()) },
  handler: async (ctx, args) => approveCorrectionRequestHandler(ctx, args),
});

/**
 * Rejects a PENDING correction request — no schedule change, no GL posting.
 * Unlike approval, a requester CAN reject/withdraw their own request (same
 * self-service-cancel precedent as approvals.cancelMyApproval); segregation
 * of duties only requires that the maker can't be the one who approves.
 */
export const rejectCorrectionRequest = mutation({
  args: { orgId: v.id("organizations"), requestId: v.id("prepaidCorrectionRequests"), decisionNote: v.optional(v.string()) },
  handler: async (ctx, args) => rejectCorrectionRequestHandler(ctx, args),
});

/** Every correction ever applied to a schedule, newest first — the accountant's audit trail for that schedule. */
export const listCorrections = query({
  args: { orgId: v.id("organizations"), scheduleId: v.id("prepaidExpenseSchedules") },
  handler: async (ctx, args) => listCorrectionsHandler(ctx, args),
});

/**
 * A schedule's unresolved cron/manual-run catch-up failures, newest first —
 * the accountant-facing detail behind listSchedules' openFailureCount, loaded
 * on demand (e.g. a status-detail popover) rather than embedded in the
 * broader org-wide schedule list.
 */
export const listOpenFailures = query({
  args: { orgId: v.id("organizations"), scheduleId: v.id("prepaidExpenseSchedules") },
  handler: async (ctx, args) => listOpenFailuresHandler(ctx, args),
});

// ─── Accountant-facing schedule list + status ────────────────────────────────

/**
 * Every prepaid amortization schedule for the org, newest first, enriched with:
 * - dueMinor: what the authoritative schedule says should be recognized by now
 * - postedMinor/pendingMinor/failedMinor: what has actually happened on the GL
 *   side (accountingEvents / the outbox) — distinct from recognizedMinor,
 *   which bumps before the GL hook runs and so can be ahead of what's posted
 * - openFailureCount: unresolved cron catch-up failures needing a retry
 * - expenseTitle/expenseVendor: joined from the source expense for display
 */
export const listSchedules = query({
  args: {
    orgId: v.id("organizations"),
    status: v.optional(
      v.union(v.literal("ACTIVE"), v.literal("FULLY_AMORTIZED"), v.literal("CANCELLED"))
    ),
  },
  handler: async (ctx, args) => listSchedulesHandler(ctx, args),
});
