import { v, ConvexError } from "convex/values";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import { requireOwnedRow, requireTenantAuth } from "./utils/tenancy";
import { PERMISSIONS } from "./utils/permissions";
import {
  getOrgCurrency,
  hookEmployeeAdvancePaid,
  isPostableNow,
} from "./accounting/workflowHooks";
import { toMinorUnits, fromMinorUnits } from "./utils/money";
import { paymentMethodValidator, normalizePaymentMethod } from "./utils/paymentMethods";
import { runWithIdempotency } from "./utils/idempotency";
import { checkPostingAllowed } from "./accountingPeriods";
import { listEligibleBanks, requireActiveBankInCurrency } from "./utils/bankAccountGuards";
import { AppErrorCode, throwAppError } from "./utils/errors";
import { createOpeningSettlementReader } from "./utils/openingSettlementBasis";
import { assertAccrualsPosted } from "./utils/payroll/accrualGuards";
import { assertAdvanceIssuancesPosted } from "./utils/payroll/advanceBalances";
import { approveRunHandler } from "./utils/payroll/approveRunHandler";
import { createRunHandler } from "./utils/payroll/createRunHandler";
import { computeCurrentPayable, payItem } from "./utils/payroll/payslipSettlement";
import { recoverAdvanceHandler } from "./utils/payroll/recoverAdvanceHandler";
import { assertNotSelfBeneficiary } from "./utils/payroll/selfBeneficiary";

// ─── Employee compensation (fixed monthly salary) ──────────────────────────────

/**
 * Sets a team member's fixed monthly salary. History is kept: the previous
 * active row (if any) is deactivated and a new active row inserted, so past
 * payroll runs still reflect the salary that applied when they ran.
 */
export const setCompensation = mutation({
  args: {
    orgId: v.id("organizations"),
    userId: v.id("users"),
    monthlySalary: v.number(),
  },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      assertNotSelfBeneficiary(authCtx, args.userId, "set your own salary");
      if (!(args.monthlySalary >= 0)) {
        throw new ConvexError("Monthly salary must be zero or a positive number.");
      }

      // Verify the target is a member of this org.
      const membership = await ctx.db
        .query("memberships")
        .withIndex("by_org_user", (q) => q.eq("orgId", args.orgId).eq("userId", args.userId))
        .unique();
      if (!membership) {
        throw new ConvexError("User is not a member of this organization.");
      }

      const currency = await getOrgCurrency(ctx, args.orgId);
      const now = Date.now();

      const existing = await ctx.db
        .query("employeeCompensation")
        .withIndex("by_org_user_active", (q) =>
          q.eq("orgId", args.orgId).eq("userId", args.userId).eq("active", true)
        )
        .collect();
      for (const row of existing) {
        await ctx.db.patch(row._id, { active: false, updatedAt: now, updatedBy: user._id });
      }

      const id = await ctx.db.insert("employeeCompensation", {
        orgId: args.orgId,
        userId: args.userId,
        monthlySalaryMinor: toMinorUnits(args.monthlySalary, currency),
        currency,
        effectiveFrom: now,
        active: true,
        createdAt: now,
        createdBy: user._id,
        updatedAt: now,
        updatedBy: user._id,
      });
      return id;
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.setCompensation failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/** Lists the active compensation for every member (salary shown in major units). */
export const listCompensation = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const rows = await ctx.db
      .query("employeeCompensation")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .filter((q) => q.eq(q.field("active"), true))
      .collect();
    return await Promise.all(
      rows.map(async (r) => {
        const u = await ctx.db.get(r.userId);
        return {
          ...r,
          monthlySalary: fromMinorUnits(r.monthlySalaryMinor, r.currency),
          userName: u?.name ?? u?.email ?? "Unknown",
        };
      })
    );
  },
});

// ─── Employee advances (سلفة) — a recoverable ASSET, not an expense ─────────────

export const listPayrollBankOptions = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
    return await listEligibleBanks(ctx, args.orgId, await getOrgCurrency(ctx, args.orgId));
  },
});

export const recordAdvance = mutation({
  args: {
    orgId: v.id("organizations"),
    userId: v.id("users"),
    amount: v.number(),
    date: v.optional(v.number()),
    method: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.id("bankAccounts")),
    note: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      assertNotSelfBeneficiary(authCtx, args.userId, "issue yourself an advance");
      if (!(args.amount > 0)) {
        throw new ConvexError("Advance amount must be a positive number.");
      }
      const membership = await ctx.db
        .query("memberships")
        .withIndex("by_org_user", (q) => q.eq("orgId", args.orgId).eq("userId", args.userId))
        .unique();
      if (!membership) {
        throw new ConvexError("User is not a member of this organization.");
      }

      // Idempotent: a double-click or network retry with the same key returns
      // the first advance instead of issuing (and disbursing) a second one.
      return await runWithIdempotency(
        ctx,
        {
          orgId: args.orgId,
          operation: "payroll.recordAdvance",
          economic: true,
          idempotencyKey: args.idempotencyKey,
          actorId: user._id,
          // `method` selects the credit account in hookEmployeeAdvancePaid, so
          // two advances identical except for it are different economic
          // instructions. It is normalized here the same way the callback
          // normalizes it, so the fingerprint matches the effect rather than
          // the raw input. `note` is hashed too: it is caller-stable, and a
          // changed one under a reused identity is a different record.
          fingerprint: JSON.stringify({
            userId: args.userId,
            amount: args.amount,
            date: args.date ?? null,
            method: normalizePaymentMethod(args.method),
            ...(args.bankAccountId ? { bankAccountId: args.bankAccountId } : {}),
            note: args.note?.trim() || null,
          }),
        },
        async () => {
          const currency = await getOrgCurrency(ctx, args.orgId);
          const now = Date.now();
          const date = args.date ?? now;
          const method = normalizePaymentMethod(args.method);
          if (method !== "CASH") {
            await requireActiveBankInCurrency(ctx, {
              orgId: args.orgId, bankAccountId: args.bankAccountId, currency,
              missingMessage: "Select the physical bank account used for this advance.",
              currencySubject: "employee advance", errorCode: AppErrorCode.PAYROLL_BANK_INVALID,
            });
          } else if (args.bankAccountId) {
            throwAppError(AppErrorCode.PAYROLL_BANK_NOT_APPLICABLE, "A cash advance cannot name a bank account.");
          }

          const advanceId = await ctx.db.insert("employeeAdvances", {
            orgId: args.orgId,
            userId: args.userId,
            amountMinor: toMinorUnits(args.amount, currency),
            recoveredMinor: 0,
            currency,
            date,
            method,
            bankAccountId: args.bankAccountId,
            status: "OUTSTANDING",
            note: args.note,
            createdBy: user._id,
            createdAt: now,
            updatedAt: now,
          });

          // GL: Dr Employee Advances (asset) / Cr cash — NOT an expense.
          await hookEmployeeAdvancePaid(ctx, {
            orgId: args.orgId,
            advanceId,
            userId: args.userId,
            amountMinor: toMinorUnits(args.amount, currency),
            currency,
            paymentMethod: method,
            bankAccountId: args.bankAccountId,
            actorId: user._id,
            occurredAt: date,
          });

          return advanceId;
        }
      );
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.recordAdvance failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/**
 * Records a direct repayment of an outstanding advance. Recovers the full
 * remaining balance by default, or a specific `amount` for a partial repayment
 * (the advance stays OUTSTANDING until fully recovered).
 */
export const recoverAdvance = mutation({
  args: {
    orgId: v.id("organizations"),
    advanceId: v.id("employeeAdvances"),
    date: v.optional(v.number()),
    method: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.id("bankAccounts")),
    amount: v.optional(v.number()),
    idempotencyKey: v.string(),
  },
  handler: (ctx, args) => recoverAdvanceHandler(ctx, args),
});

/** Lists advances (optionally only outstanding), amounts shown in major units. */
export const listAdvances = query({
  args: {
    orgId: v.id("organizations"),
    onlyOutstanding: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const rows = await ctx.db
      .query("employeeAdvances")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .filter((q) => q.neq(q.field("isDeleted"), true))
      .collect();
    const filtered = args.onlyOutstanding ? rows.filter((r) => r.status === "OUTSTANDING") : rows;
    return await Promise.all(
      filtered.map(async (r) => {
        const u = await ctx.db.get(r.userId);
        return {
          ...r,
          amount: fromMinorUnits(r.amountMinor, r.currency),
          recovered: fromMinorUnits(r.recoveredMinor, r.currency),
          outstanding: fromMinorUnits(r.amountMinor - r.recoveredMinor, r.currency),
          userName: u?.name ?? u?.email ?? "Unknown",
        };
      })
    );
  },
});

// ─── Monthly payroll run (Option A: commissions paid through payroll) ───────────

/**
 * Builds a DRAFT payroll run for a period: one payslip item per active employee
 * who has a salary and/or unpaid commissions. Advances are deducted up to gross.
 * Nothing posts to the GL yet — that happens on approve (accrue) and pay.
 */
export const createRun = mutation({
  args: {
    orgId: v.id("organizations"),
    periodYear: v.number(),
    periodMonth: v.number(),
  },
  handler: (ctx, args) => createRunHandler(ctx, args),
});

/**
 * Cancels a DRAFT run. Only drafts: nothing has posted to the GL yet, so
 * cancellation is purely operational and frees the period for a fresh run
 * (the createRun clash check ignores CANCELLED runs). Reversing an APPROVED
 * or PAID run requires offsetting journal entries and is deliberately NOT
 * offered here — that's a manual accounting correction until a dedicated
 * reversal flow ships.
 */
export const cancelRun = mutation({
  args: { orgId: v.id("organizations"), runId: v.id("payrollRuns") },
  handler: async (ctx, args) => {
    try {
      const { user } = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const run = await ctx.db.get(args.runId);
      if (!run || run.orgId !== args.orgId) throw new ConvexError("Payroll run not found.");
      if (run.status !== "DRAFT") {
        throw new ConvexError(
          "Only a draft payroll run can be cancelled. Approved or paid runs need an accounting reversal."
        );
      }
      const now = Date.now();
      await ctx.db.patch(args.runId, {
        status: "CANCELLED",
        cancelledBy: user._id,
        cancelledAt: now,
        updatedAt: now,
      });
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.cancelRun failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/**
 * Approves a DRAFT run: accrues each payslip's salary (Dr Salaries Expense /
 * Cr Salaries Payable) and ensures each consumed commission is accrued (Dr
 * Commission Expense / Cr Commission Payable — idempotent for AUTO, first-time
 * for MANUAL), so the payable exists before the payment clears it.
 */
export const approveRun = mutation({
  args: { orgId: v.id("organizations"), runId: v.id("payrollRuns") },
  handler: (ctx, args) => approveRunHandler(ctx, args),
});

/**
 * Pays an APPROVED run: for each payslip, recovers advances (oldest first),
 * posts the payslip payment (clears salary + commission payables, credits
 * Employee Advances, pays net cash), and marks the consumed commissions paid.
 * The commission payable is cleared by the payroll payment itself, so
 * hookCommissionPaid is NOT called (that would double-clear it).
 */
export const payRun = mutation({
  args: {
    orgId: v.id("organizations"),
    runId: v.id("payrollRuns"),
    method: v.optional(paymentMethodValidator),
    bankAccountId: v.optional(v.id("bankAccounts")),
  },
  handler: async (ctx, args) => {
    try {
      const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
      const { user } = authCtx;
      const run = await requireOwnedRow(ctx, args.orgId, "payrollRuns", args.runId, "Payroll run not found.");
      if (run.status !== "APPROVED") throw new ConvexError("Only an approved payroll run can be paid.");

      const openingReader = createOpeningSettlementReader(ctx, args.orgId);
      const now = Date.now();
      const method = normalizePaymentMethod(args.method);
      const items = await ctx.db
        .query("payrollItems")
        .withIndex("by_run", (q) => q.eq("runId", args.runId))
        .collect();

      // Separation of duties: a non-owner cannot pay a run that pays them.
      for (const item of items) assertNotSelfBeneficiary(authCtx, item.userId, "pay a payroll run that pays you");

      // Reapproval-on-drift: payment recomputes each payslip from live state to
      // avoid double-paying, but that means the cash actually paid could differ
      // from what was approved (a new advance issued, a commission paid/cancelled
      // elsewhere, an advance repaid directly). Paying a different amount than was
      // authorized is a control failure, so if any payslip's live payable differs
      // from its immutable approved snapshot, send the run back for re-approval
      // instead of paying. Returning (not throwing) so the transition persists.
      let drifted = false;
      for (const item of items) {
        const cur = await computeCurrentPayable(ctx, args.orgId, item, openingReader);
        const approvedGross = item.approvedGrossMinor ?? item.grossMinor;
        const approvedNet = item.approvedNetMinor ?? item.netMinor;
        if (cur.grossMinor !== approvedGross || cur.netMinor !== approvedNet) {
          drifted = true;
          break;
        }
      }
      if (drifted) {
        await ctx.db.patch(args.runId, {
          status: "NEEDS_REAPPROVAL",
          reapprovalReason:
            "A payslip's pay changed after approval (a commission or advance moved). Re-approve to authorize the current amounts before paying.",
          updatedAt: now,
        });
        return { status: "NEEDS_REAPPROVAL" as const };
      }

      if (method !== "CASH") {
        await requireActiveBankInCurrency(ctx, {
          orgId: args.orgId, bankAccountId: args.bankAccountId, currency: run.currency,
          missingMessage: "Select the physical bank account used to pay this payroll run.",
          currencySubject: "payroll payment", errorCode: AppErrorCode.PAYROLL_BANK_INVALID,
        });
      } else if (args.bankAccountId) {
        throwAppError(AppErrorCode.PAYROLL_BANK_NOT_APPLICABLE, "A cash payroll run cannot name a bank account.");
      }

      // Accrual-before-payment: if the payment itself will hit the ledger now,
      // every prerequisite accrual must already be POSTED — otherwise the
      // payment debits a payable that is still queued (e.g. the accrual is dated
      // to a closed period), driving Salaries/Commission Payable negative until
      // the old period is opened. When the payment would itself queue (no open
      // period now), it drains after the accrual, so no guard is needed.
      // ...but "would itself queue" is only harmless when NO period covers today
      // yet: that entry waits, burns no attempts, and posts when the month opens.
      // A CLOSED or LOCKED current period is the opposite — the payment burns
      // every retry and dead-letters, leaving the run marked PAID with the
      // payable never cleared and a FAILED row blocking every future close.
      // Refuse before anything is written rather than pay into a ledger that can
      // never record it.
      const todayCheck = await checkPostingAllowed(ctx, args.orgId, now);
      if (!todayCheck.ok && !todayCheck.waiting) {
        // CLOSED and LOCKED both land here and need different actions: a
        // locked period cannot be reopened through the normal mutation at all
        // (accountingPeriods.reopen refuses it). Listing both remedies and
        // leaving the operator to work out which applies is only half the fix —
        // checkPostingAllowed does not report the status, so read the period.
        const todayPeriod = await ctx.db
          .query("accountingPeriods")
          .withIndex("by_org_startDate", (q) => q.eq("orgId", args.orgId))
          .filter((q) =>
            q.and(q.lte(q.field("startDate"), now), q.gte(q.field("endDate"), now))
          )
          .first();
        throw new ConvexError(
          todayPeriod?.status === "LOCKED"
            ? "Today's accounting period is LOCKED, so this payroll payment could never post. A locked period cannot be reopened normally — use the authorized break-glass process before paying this run."
            : "Today's accounting period is CLOSED, so this payroll payment could never post. Reopen it before paying this run."
        );
      }
      const postableNow = await isPostableNow(ctx, args.orgId, now);
      if (postableNow) {
        await assertAccrualsPosted(ctx, args.orgId, items);
      }
      await assertAdvanceIssuancesPosted(ctx, args.orgId, items, postableNow, now);

      let paidGrossMinor = 0;
      let paidNetMinor = 0;
      for (const item of items) {
        const paid = await payItem(ctx, { orgId: args.orgId, item, method, bankAccountId: args.bankAccountId, actorId: user._id, now, openingReader });
        paidGrossMinor += paid.grossMinor;
        paidNetMinor += paid.netMinor;
      }

      await ctx.db.patch(args.runId, {
        status: "PAID",
        paidBy: user._id,
        paidAt: now,
        paidMethod: method,
        paidBankAccountId: args.bankAccountId,
        totalGrossMinor: paidGrossMinor,
        totalNetMinor: paidNetMinor,
        updatedAt: now,
      });
      return { status: "PAID" as const };
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error("payroll.payRun failed", error);
      throw new ConvexError("An unexpected error occurred. Please try again later.");
    }
  },
});

/** Lists payroll runs (newest first) with their item counts. */
export const listRuns = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const runs = await ctx.db
      .query("payrollRuns")
      .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
      .order("desc")
      .collect();
    return runs.map((r) => ({
      ...r,
      totalGross: fromMinorUnits(r.totalGrossMinor, r.currency),
      totalNet: fromMinorUnits(r.totalNetMinor, r.currency),
    }));
  },
});

/** Lists the payslip items of one run (amounts in major units). */
export const listRunItems = query({
  args: { orgId: v.id("organizations"), runId: v.id("payrollRuns") },
  handler: async (ctx, args) => {
    await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.VIEW_PAYROLL]);
    const run = await ctx.db.get(args.runId);
    if (!run || run.orgId !== args.orgId) throw new ConvexError("Payroll run not found.");
    const items = await ctx.db
      .query("payrollItems")
      .withIndex("by_run", (q) => q.eq("runId", args.runId))
      .collect();
    return await Promise.all(
      items.map(async (i) => {
        const u = await ctx.db.get(i.userId);
        return {
          ...i,
          userName: u?.name ?? u?.email ?? "Unknown",
          baseSalary: fromMinorUnits(i.baseSalaryMinor, i.currency),
          commission: fromMinorUnits(i.commissionMinor + (i.openingCommissionMinor ?? 0), i.currency),
          openingCommission: fromMinorUnits(i.openingCommissionMinor ?? 0, i.currency),
          advanceDeduction: fromMinorUnits(i.advanceDeductionMinor, i.currency),
          gross: fromMinorUnits(i.grossMinor, i.currency),
          net: fromMinorUnits(i.netMinor, i.currency),
        };
      })
    );
  },
});
