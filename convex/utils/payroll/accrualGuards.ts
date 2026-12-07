import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { toMinorUnits } from "../money";
import { accrualStillQueued } from "../payrollRunGuards";
import { commissionEntriesOutstandingStatus, recognizedCommissionMinor, safeAdjustmentSeq } from "../../accounting/workflowHooks";

// Payment guard: every accrual a run clears must already be posted. Moved verbatim out of convex/payroll.ts (SCRUM-1112 size split); behavior unchanged.

/**
 * Guards payment: every salary and still-settleable commission accrual for the
 * run must already be POSTED before the payment (which will post now) clears the
 * corresponding payable. A queued accrual (e.g. dated to a closed period) means
 * the payable does not yet exist in the GL — paying would drive it negative.
 */
export async function assertAccrualsPosted(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  items: {
    _id: Id<"payrollItems">;
    baseSalaryMinor: number;
    commissionSaleIds: Id<"sales">[];
    commissionLineIds?: Id<"dealCommissionLines">[];
    currency: string;
  }[]
): Promise<void> {
  for (const item of items) {
    for (const lineId of item.commissionLineIds ?? []) {
      const failed = await ctx.db
        .query("pendingAccountingEvents")
        .withIndex("by_org_idempotency", (q) =>
          q.eq("orgId", orgId).eq("idempotencyKey", `commission_line_accrued_${lineId}`)
        )
        .filter((q) => q.eq(q.field("status"), "FAILED"))
        .first();
      if (failed) {
        throw new ConvexError(
          "A ledger entry for a commission line in this run has failed and needs to be retried before you can pay. Ask an administrator to retry it from Accounting → Setup."
        );
      }
      if (await accrualStillQueued(ctx, orgId, `commission_line_accrued_${lineId}`)) {
        throw new ConvexError(
          "A commission line in this run hasn't posted to the ledger yet (its accounting period may be closed). Open the period so it posts, then pay."
        );
      }
    }
    if (item.baseSalaryMinor > 0 && (await accrualStillQueued(ctx, orgId, `payroll_accrued_${item._id}`))) {
      throw new ConvexError(
        "This run's salary accrual hasn't posted to the ledger yet (its accounting period may be closed). Open the period so the accrual posts, then pay."
      );
    }
    for (const saleId of item.commissionSaleIds) {
      const sale = await ctx.db.get(saleId);
      if (!sale || sale.commissionPaidAt != null || !sale.commissionAmount || sale.commissionAmount <= 0) continue;
      // Corrections credit Commission Payable exactly as the accrual does, so
      // checking the accrual alone was not enough: payment debits the full
      // CORRECTED amount (settleItemCommissions re-derives it from the live
      // sale), and a queued correction means the GL only holds the original —
      // the difference comes straight out of the payable as a negative.
      // Outstanding STATUS, not merely "is it queued". `commissionEntriesStillQueued`
      // matches any row that is not POSTED, which includes a dead-lettered FAILED
      // one — and no drain ever reads FAILED rows, so every period-based remedy
      // below is powerless against it. sales.ts:assertCommissionEntriesPosted has
      // branched on this for several rounds, with a comment warning against
      // exactly the instruction this function was still giving; payroll simply
      // was never brought in line.
      const outstanding = await commissionEntriesOutstandingStatus(ctx, orgId, sale);
      if (outstanding === "FAILED") {
        throw new ConvexError(
          "A ledger entry for a commission in this run has failed and needs to be retried before you can pay. Ask an administrator to retry it from Accounting → Setup."
        );
      }
      if (outstanding === "PENDING") {
        // Name the state rather than guessing at it. "Open the period" is the
        // wrong instruction when no period covers the sale at all — the entry is
        // then waiting on a month that has to be CREATED first, and an operator
        // told to open something that does not exist has no way forward. This is
        // the state a round-11 review reported as an inescapable deadlock; the
        // escape is real, it just was not being said.
        const saleMonth = new Date(sale.saleDate).toISOString().slice(0, 7);
        // Three different states, three different remedies. `checkPostingAllowed`
        // reports "no period" and "period exists but is FUTURE" identically as
        // waiting:true, and telling someone to CREATE a period that already
        // exists is its own dead end — they get "Period X already exists" and
        // are no better off. So the period is looked up directly.
        const period = await ctx.db
          .query("accountingPeriods")
          .withIndex("by_org_startDate", (q) => q.eq("orgId", orgId))
          .filter((q) =>
            q.and(
              q.lte(q.field("startDate"), sale.saleDate),
              q.gte(q.field("endDate"), sale.saleDate)
            )
          )
          .first();
        if (!period) {
          throw new ConvexError(
            `A commission in this run is dated ${saleMonth}, which no accounting period covers, so it cannot post. Create and open a period covering ${saleMonth}, then pay this run.`
          );
        }
        if (period.status === "CLOSED" || period.status === "LOCKED") {
          throw new ConvexError(
            `A commission in this run is dated ${saleMonth}, whose accounting period is ${period.status}, so it cannot post. Reopen that period, then pay this run.`
          );
        }
        if (period.status === "FUTURE") {
          throw new ConvexError(
            `A commission in this run is dated ${saleMonth}, whose accounting period has not been opened yet. Open it, then pay this run.`
          );
        }
        // The period is OPEN, so nothing about the calendar is blocking this —
        // the entry simply has not drained yet, or has dead-lettered. Sending
        // the user to open a period that is already open would be one more
        // instruction that changes nothing.
        throw new ConvexError(
          "A commission entry for this run hasn't posted to the ledger yet. If it does not clear shortly, ask an administrator to retry it from Accounting → Setup, then pay."
        );
      }
      // Payment debits the payable by the sale's amount while the GL carries
      // what the entries recognized. Normally identical, because every change
      // posts a matching delta — but not if the row was written outside those
      // paths. Paying across the gap drives Commission Payable negative.
      const recognized = await recognizedCommissionMinor(ctx, orgId, sale, item.currency);
      if (recognized === null) {
        // `safeAdjustmentSeq`, not `Number.isSafeInteger`. recognizedCommissionMinor
        // returns null for a counter that is negative or past the ceiling too, and
        // both of those ARE safe integers — so a raw-JSON `commissionAdjustmentSeq:
        // -3` sent accounting to reconcile a currency that was never the problem.
        // sales.ts:assertCommissionRecognitionMatches already uses the right test.
        throw new ConvexError(
          safeAdjustmentSeq(sale.commissionAdjustmentSeq) !== null
            ? "A commission on this run has a recognized total that cannot be read — either it was recognized in a different currency than the run pays, or a posted entry carries an unreadable amount. Have accounting reconcile it before paying."
            : "A commission on this run has an unreadable correction history. Have accounting review it before paying."
        );
      }
      if (recognized !== toMinorUnits(sale.commissionAmount, item.currency)) {
        throw new ConvexError(
          "A commission on this run does not match what the ledger recognized for it, so the run cannot be paid. Have accounting review it."
        );
      }
    }
  }
}
