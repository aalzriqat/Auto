import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { requireTenantAuth } from "../tenancy";
import { PERMISSIONS } from "../permissions";
import { toMinorUnits } from "../money";
import { isCommissionOwed } from "../commission";
import { commissionHeldForUnsettledBalance } from "../commissionBalanceHold";
import { createOpeningSettlementReader } from "../openingSettlementBasis";
import { openingCommissionsForItem } from "../openingCommissionBasis";
import {
  commissionAccountingDate,
  commissionAccrualStrandedReason,
  hookCommissionAccrued,
  hookPayrollAccrued,
} from "../../accounting/workflowHooks";
import { outstandingAdvanceMinor } from "./advanceBalances";
import { isDealLineOwed, resolveSalariesForPeriod } from "./payrollRunSources";
import { assertNotSelfBeneficiary } from "./selfBeneficiary";

export async function approveRunHandler(
  ctx: MutationCtx,
  args: { orgId: Id<"organizations">; runId: Id<"payrollRuns"> }
) {
  try {
    const authCtx = await requireTenantAuth(ctx, args.orgId, [PERMISSIONS.MANAGE_PAYROLL]);
    const { user } = authCtx;
    const run = await ctx.db.get(args.runId);
    if (!run || run.orgId !== args.orgId) throw new ConvexError("Payroll run not found.");
    // A DRAFT is approved for the first time; a NEEDS_REAPPROVAL run (payment
    // found its payable drifted from the approved figures) is re-approved.
    const isReapproval = run.status === "NEEDS_REAPPROVAL";
    if (run.status !== "DRAFT" && !isReapproval) {
      throw new ConvexError("Only a draft or re-approval-pending payroll run can be approved.");
    }

    const now = Date.now();
    // Recognize the accrual in the period worked, not the approval month.
    const accrualDate = run.accountingDate ?? now;
    const items = await ctx.db
      .query("payrollItems")
      .withIndex("by_run", (q) => q.eq("runId", args.runId))
      .collect();

    // Separation of duties: a non-owner cannot approve a run that pays them.
    for (const item of items) assertNotSelfBeneficiary(authCtx, item.userId, "approve a payroll run that pays you");

    // A draft is NOT a frozen authorization. Revalidate membership and
    // re-derive salary from live compensation at approval time:
    //  - an employee offboarded/removed after drafting must not be accrued or
    //    paid (their period settlement is a separate manual adjustment), and
    //  - a salary corrected (up, down, or to zero) between draft and approval
    //    must be the amount that actually accrues and is approved — the draft's
    //    baseSalaryMinor snapshot is not trusted.
    const activeMemberIds = new Set(
      (
        await ctx.db
          .query("memberships")
          .withIndex("by_org", (q) => q.eq("orgId", args.orgId))
          .collect()
      )
        .filter((m) => !m.offboardingStatus)
        .map((m) => m.userId)
    );
    for (const item of items) {
      if (!activeMemberIds.has(item.userId)) {
        throw new ConvexError(
          "An employee on this draft is no longer an active member. Cancel this draft and create a fresh run for the period."
        );
      }
    }
    const salaryByUser = await resolveSalariesForPeriod(
      ctx,
      args.orgId,
      accrualDate,
      run.currency,
      activeMemberIds
    );

    // Approval RE-DERIVES each item from live state and freezes it, so the
    // amount accrued to the GL, the amount stored on the payslip, and the
    // approved run total can never disagree — e.g. a MANUAL commission edited
    // between draft and approval accrues, and is approved, at its live value.
    const openingReader = createOpeningSettlementReader(ctx, args.orgId);
    const openingByItem = new Map<Id<"payrollItems">, Awaited<ReturnType<typeof openingCommissionsForItem>>>();
    // Validate every opening source before the first salary/commission accrual or item write.
    for (const item of items) {
      if (item.orgId !== args.orgId) throw new ConvexError("Payroll item is unavailable in this organization.");
      openingByItem.set(item._id, await openingCommissionsForItem(ctx, item, openingReader));
    }
    let approvedGross = 0;
    let approvedNet = 0;
    // Sales dropped from this run because their commission cannot be
    // recognized yet. Reported back rather than only logged: approval silently
    // paying less than the draft showed is exactly the kind of change an
    // approver must be told about.
    const skippedCommissionSaleIds: Id<"sales">[] = [];
    for (const item of items) {
      // On re-approval the salary was already accrued at the first approval —
      // keep that frozen amount (its accrual key is idempotent, so re-resolving
      // a since-changed salary here could not update the posted accrual and
      // would desync the payable). Only a first DRAFT approval resolves salary.
      const baseSalaryMinor = isReapproval ? item.baseSalaryMinor : (salaryByUser.get(item.userId) ?? 0);
      if (baseSalaryMinor > 0) {
        await hookPayrollAccrued(ctx, {
          orgId: args.orgId,
          itemId: item._id,
          runId: args.runId,
          userId: item.userId,
          amountMinor: baseSalaryMinor,
          currency: item.currency,
          actorId: user._id,
          occurredAt: accrualDate,
        });
      }
      let commissionMinor = 0;
      const liveSaleIds: Id<"sales">[] = [];
      for (const saleId of item.commissionSaleIds) {
        const sale = await ctx.db.get(saleId);
        // A sale can leave the payable population between draft and approval:
        // cancelled/voided sales get their accrual REVERSED by the void hook,
        // so accruing (or later paying) them here would corrupt the payable.
        // Same shared rule as the sweep and the settlement path.
        if (!sale || !isCommissionOwed(sale)) continue;
        // SCRUM-968: a balance sale whose customer invoice is no longer settled is dropped, not accrued or paid here.
        if (await commissionHeldForUnsettledBalance(ctx, sale)) continue;
        // The last accrual path that dated itself independently. For a sale
        // that already accrued this is a no-op on the shared key — but for a
        // BACKLOG sale that never did, this creates the first accrual, and
        // dating it at the payroll period rather than the sale defeats the
        // whole point of earned-time recognition for exactly the population
        // the backfill exists to fix. Whichever runs first wins the key, so
        // approval racing the backfill decided the date.
        // A backlog sale that never accrued, whose own period is CLOSED or
        // LOCKED, cannot be recognized at all: the entry below would queue,
        // burn every retry and dead-letter into a row that blocks payment and
        // every future close. So it is skipped, exactly like the cancelled
        // sale above — dropped from commissionMinor and liveSaleIds, so this
        // run neither accrues nor pays it.
        //
        // Skipped, NOT refused. Throwing here aborts approveRun for every
        // payslip in the run, and the sweep that builds a run
        // (collectUnpaidCommissions) filters on isCommissionOwed, active
        // membership and saleDate only — it has no period filter — so the same
        // stranded sale returns in every future draft. Cancelling the draft
        // does not break that loop. One sale in a LOCKED period, which cannot
        // be reopened, would have held the whole organization's salaries
        // hostage with no in-product way out.
        //
        // The commission is not lost or hidden: the sale still reads as owed
        // on the commissions page, and the recognition-divergence control
        // counts it under unrecognizedCount at every period close.
        //
        // Already-accrued sales are unaffected — the hook is a no-op for them,
        // and so is this check.
        const strandedReason = await commissionAccrualStrandedReason(
          ctx,
          args.orgId,
          saleId,
          sale.saleDate
        );
        if (strandedReason !== null) {
          console.warn(
            `[payroll] org ${args.orgId}: skipping sale ${saleId} — ${strandedReason}`
          );
          skippedCommissionSaleIds.push(saleId);
          continue;
        }
        await hookCommissionAccrued(ctx, {
          orgId: args.orgId,
          saleId,
          salespersonId: sale.salespersonId,
          amountMinor: toMinorUnits(sale.commissionAmount, item.currency),
          currency: item.currency,
          actorId: user._id,
          occurredAt: await commissionAccountingDate(ctx, args.orgId, saleId, sale.saleDate),
        });
        commissionMinor += toMinorUnits(sale.commissionAmount, item.currency);
        liveSaleIds.push(saleId);
      }

      // Extra deal commission lines were accrued when they were registered;
      // approval only keeps the ones that are still owed.
      const liveLineIds: Id<"dealCommissionLines">[] = [];
      for (const lineId of item.commissionLineIds ?? []) {
        const line = await ctx.db.get(lineId);
        if (!line || line.employeeId !== item.userId || !(await isDealLineOwed(ctx, args.orgId, line, item.currency))) continue;
        commissionMinor += line.amountMinor;
        liveLineIds.push(lineId);
      }

      const opening = openingByItem.get(item._id);
      if (!opening) throw new ConvexError("Opening commission approval proof is unavailable.");
      const grossMinor = baseSalaryMinor + commissionMinor + opening.minor;
      const advanceDeductionMinor = Math.min(
        await outstandingAdvanceMinor(ctx, args.orgId, item.userId, item.currency),
        grossMinor
      );
      const netMinor = grossMinor - advanceDeductionMinor;
      await ctx.db.patch(item._id, {
        baseSalaryMinor,
        commissionMinor,
        commissionSaleIds: liveSaleIds,
        commissionLineIds: liveLineIds,
        ...(item.openingCommissionLiabilityIds !== undefined ? { openingCommissionMinor: opening.minor, openingCommissionLiabilityIds: opening.settlements.map(row => row.liabilityId) } : {}),
        advanceDeductionMinor,
        grossMinor,
        netMinor,
        // Immutable authorization snapshot (payment overwrites grossMinor/
        // netMinor with the paid figures; these stay put for the drift check).
        approvedGrossMinor: grossMinor,
        approvedNetMinor: netMinor,
      });
      approvedGross += grossMinor;
      approvedNet += netMinor;
    }

    // Reject a meaningless zero-value FIRST approval — nothing to pay, so the
    // user should cancel and rebuild (a DRAFT is still cancellable, so this is
    // not a dead end). A re-approval is allowed to settle to zero (its accruals
    // already posted and it can no longer be cancelled), and payment safely
    // skips the all-zero journal.
    if (!isReapproval && approvedGross <= 0) {
      // "Cancel and rebuild" is only honest advice when rebuilding could
      // produce a different draft. If the run came to zero because every
      // commission in it was skipped, the sweep will select those same sales
      // again and the next draft is identical — so the instruction has to name
      // the actual blocker instead of sending the user round a closed loop.
      throw new ConvexError(
        skippedCommissionSaleIds.length > 0
          ? `Nothing to approve: the only pay in this run is ${skippedCommissionSaleIds.length} commission(s) whose accounting period is closed or locked, so they cannot be recognized. Reopen that period (a locked one needs the break-glass process) — rebuilding this run will produce the same draft.`
          : "Nothing to approve: no payslip has a positive gross. Cancel this draft and create a fresh run."
      );
    }

    await ctx.db.patch(args.runId, {
      status: "APPROVED",
      approvedBy: user._id,
      approvedAt: now,
      // Freeze the re-derived totals: approved == accrued == item snapshots.
      totalGrossMinor: approvedGross,
      totalNetMinor: approvedNet,
      approvedGrossMinor: approvedGross,
      approvedNetMinor: approvedNet,
      reapprovalReason: undefined,
      updatedAt: now,
    });

    // The caller is told what was left out, so a run that approves for less
    // than the draft displayed does not do so silently.
    return { skippedCommissionSaleIds };
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    console.error("payroll.approveRun failed", error);
    throw new ConvexError("An unexpected error occurred. Please try again later.");
  }
}
