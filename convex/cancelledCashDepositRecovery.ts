import { ConvexError, v } from "convex/values";
import { query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation } from "./functions";
import { reverseAccountingEvent, isPostedReversalOf } from "./accounting/reversals";
import { restoreCommitment } from "./commitments";
import type { RestorationIntent } from "./commitments";
import { writeAuditLog } from "./utils/auditLog";
import { readRecoveryBalanceProof } from "./utils/cashDepositRecoveryBalances";
import {
  RECOVERY_CURRENCY,
  cashDepositRecoveryKey,
  requireRecoveryJournal,
} from "./utils/cashDepositRecoveryLedger";
import { resolveLineageTip } from "./utils/commitmentKernel";
import { resolveCanonicalBinding } from "./utils/commitmentSources";
import { reinstateDirectDepositHold } from "./utils/commitmentWriters";
import { hasLiveCommitmentBasis } from "./utils/commitments/liveBasis";
import { resolveOwnership } from "./utils/commitments/ownership";
import { assertQuoteDepositConservation } from "./utils/depositAllocation";
import { syncVehicleHoldStatus } from "./utils/depositHelpers";
import { creditDecisionForStatus, handoverStatusForFacts } from "./utils/financingEconomics";
import { readPostedQuoteDepositMinor } from "./utils/firstPaymentEvidence";
import { assertPostingAllowed } from "./utils/postingPeriod";
import { requireOwnedRow } from "./utils/tenancy";

import {
  INCOME,
  LIABILITY,
  readCase,
  readConfiguredRecovery,
  refuseRecovery,
  requireCase,
} from "./utils/cashDepositRecoveryCase";
import type { RecoveryCase, RecoverySpec } from "./utils/cashDepositRecoveryCase";

async function readAuthority(ctx: QueryCtx, state: RecoveryCase) {
  const { app, deposit, root, decision, orgId, vehicle } = state;
  const finance = { kind: "FINANCE", applicationId: app._id } as const;
  const depositSource = { kind: "DEPOSIT", depositId: deposit._id } as const;
  requireCase(root.lineageRootId && app.currentCommitmentClaims?.length === 1);
  const [appBinding, depositBinding, tip, ownership, latestStatus] = await Promise.all([
    resolveCanonicalBinding(ctx, decision, {
      source: finance,
      vehicleId: vehicle._id,
    }),
    resolveCanonicalBinding(ctx, decision, {
      source: depositSource,
      vehicleId: vehicle._id,
    }),
    resolveLineageTip(ctx, decision, root.lineageRootId),
    resolveOwnership(ctx, orgId, vehicle._id),
    ctx.db
      .query("applicationStatusLog")
      .withIndex("by_application", (q) => q.eq("applicationId", app._id))
      .order("desc")
      .first(),
  ]);
  requireCase(appBinding.ok && depositBinding.ok && tip.kind !== "CORRUPT" && latestStatus?.orgId === orgId);
  return {
    appBinding: appBinding.binding,
    depositBinding: depositBinding.binding,
    finance,
    depositSource,
    tip,
    ownership,
    latestStatus,
  };
}

async function verifyState(ctx: QueryCtx, state: RecoveryCase) {
  const { app, decision, deposit, forfeited, forfeitureJournal, orgId, reversal, root, vehicle, spec } = state;
  const authority = await readAuthority(ctx, state);
  const { appBinding, depositBinding, tip, ownership, latestStatus } = authority;
  requireCase(appBinding.claim.status === "ACTIVE" && depositBinding.claim.status === "ACTIVE");
  if (!reversal) {
    requireCase(
      app.status === "CANCELLED" &&
        app.cancelledAt === spec.cancelledAt &&
        latestStatus.fromStatus === "APPROVED" &&
        latestStatus.toStatus === "CANCELLED" &&
        latestStatus.changedAt === app.cancelledAt &&
        latestStatus.changedBy === app.cancelledBy &&
        deposit.status === "FORFEITED" &&
        deposit.releasedAmountMinor === spec.amountMinor &&
        deposit.forfeitedAmountMinor === spec.amountMinor &&
        !deposit.holdActive &&
        !appBinding.live &&
        !depositBinding.live &&
        !tip.isOpen &&
        tip.root._id === root._id &&
        appBinding.root._id === root._id &&
        depositBinding.root._id === root._id &&
        ownership.kind === "FREE" &&
        vehicle.status === "AVAILABLE" &&
        !forfeited.reversedByEventId &&
        !forfeitureJournal.reversedByJournalEntryId,
    );
    for (const claim of [appBinding.claim, depositBinding.claim]) {
      requireCase((await successors(ctx, orgId, claim._id)).length === 0);
    }
    return { ...authority, reversalNumber: null };
  }
  requireCase(
    reversal.idempotencyKey === cashDepositRecoveryKey(deposit._id) &&
      isPostedReversalOf(reversal, forfeited._id) &&
      forfeited.reversedByEventId === reversal._id &&
      app.status === "UNDER_REVIEW" &&
      latestStatus.fromStatus === "CANCELLED" &&
      latestStatus.toStatus === "UNDER_REVIEW" &&
      latestStatus.note === cashDepositRecoveryKey(deposit._id) &&
      deposit.status === "HELD" &&
      deposit.holdActive &&
      !deposit.releasedAmountMinor &&
      !deposit.forfeitedAmountMinor &&
      vehicle.status === "RESERVED" &&
      appBinding.live &&
      depositBinding.live &&
      ownership.kind === "OWNED" &&
      tip.isOpen &&
      tip.root._id === ownership.root._id &&
      tip.root.restoredFromRootId === root._id &&
      appBinding.root._id === tip.root._id &&
      depositBinding.root._id === tip.root._id &&
      appBinding.claim.restoredFromClaimId &&
      depositBinding.claim.restoredFromClaimId,
  );
  for (const claim of [appBinding.claim, depositBinding.claim]) {
    await requireUnbranchedPredecessor(ctx, orgId, root._id, claim);
  }
  requireCase(
    (await readPostedQuoteDepositMinor(ctx, {
      app,
      deposits: [deposit],
      currency: RECOVERY_CURRENCY,
      cutoff: decision.now,
    })) === spec.amountMinor,
  );
  const journal = await requireRecoveryJournal(ctx, orgId, reversal, {
    type: "JOURNAL_REVERSAL",
    amountMinor: spec.amountMinor,
    customerId: app.customerId,
    vehicleId: vehicle._id,
    status: "POSTED",
    debit: INCOME,
    credit: LIABILITY,
  });
  requireCase(
    journal.reversalOfJournalEntryId === forfeitureJournal._id &&
      forfeitureJournal.reversedByJournalEntryId === journal._id &&
      !journal.reversedByJournalEntryId &&
      journal.category === "REVERSAL" &&
      journal.accountingDate >= forfeitureJournal.accountingDate &&
      journal.accountingDate <= decision.now,
  );
  return { ...authority, reversalNumber: journal.journalNumber };
}

function successors(ctx: QueryCtx, orgId: Id<"organizations">, claimId: Id<"vehicleCommitmentClaims">) {
  return ctx.db
    .query("vehicleCommitmentClaims")
    .withIndex("by_org_restored_from", (q) => q.eq("orgId", orgId).eq("restoredFromClaimId", claimId))
    .take(2);
}

async function requireUnbranchedPredecessor(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  rootId: Id<"commitmentRoots">,
  claim: Doc<"vehicleCommitmentClaims">,
) {
  const predecessorId = claim.restoredFromClaimId;
  requireCase(predecessorId);
  const [old, next] = await Promise.all([
    requireOwnedRow(ctx, orgId, "vehicleCommitmentClaims", predecessorId),
    successors(ctx, orgId, predecessorId),
  ]);
  requireCase(
    old.rootId === rootId &&
      old.status === "ACTIVE" &&
      old.evidenceKind === claim.evidenceKind &&
      old.vehicleId === claim.vehicleId &&
      old.quoteId === claim.quoteId &&
      old.applicationId === claim.applicationId &&
      old.depositId === claim.depositId &&
      next.length === 1 &&
      next[0]?._id === claim._id,
  );
}

const datedBalances = v.object({
  cash: v.array(v.object({ currency: v.string(), balanceMinor: v.number() })),
  banks: v.array(v.object({ bankId: v.id("bankAccounts"), balanceMinor: v.number() })),
});

export const plan = query({
  args: {},
  returns: v.object({
    dealNumber: v.number(),
    receipt: v.string(),
    recoveryJournal: v.union(v.string(), v.null()),
    status: v.union(v.literal("RECOVERED"), v.literal("PREFLIGHT_PASSED")),
    assessedAt: v.number(),
    liquidity: v.object({
      historicalDate: v.string(),
      historical: datedBalances,
      current: datedBalances,
    }),
  }),
  handler: async (ctx) => {
    try {
      const now = Date.now();
      const spec = readConfiguredRecovery();
      const state = await readCase(ctx, spec, now);
      const result = await verifyState(ctx, state);
      if (!result.reversalNumber) await assertRecoveryAvailable(ctx, state);
      return {
        dealNumber: spec.dealNumber,
        receipt: state.voucher.voucherNumber,
        recoveryJournal: result.reversalNumber,
        status: result.reversalNumber ? ("RECOVERED" as const) : ("PREFLIGHT_PASSED" as const),
        assessedAt: now,
        liquidity: await readRecoveryBalanceProof(ctx, state.orgId, now, spec.historicalDate),
      };
    } catch (error) {
      return refuseRecovery(error);
    }
  },
});

async function assertRecoveryAvailable(ctx: QueryCtx, state: RecoveryCase) {
  const { orgId, vehicle, decision, forfeitureJournal } = state;
  // Multi-vehicle completion persists one sale row per vehicle.
  const completedSales = await ctx.db
    .query("sales")
    .withIndex("by_org_status_live_saleDate", (q) => q.eq("orgId", orgId).eq("status", "COMPLETED"))
    .take(257);
  requireCase(completedSales.length <= 256 && !completedSales.some((sale) => sale.vehicleId === vehicle._id));
  requireCase(
    decision.now >= forfeitureJournal.accountingDate &&
      !(await hasLiveCommitmentBasis(ctx, {
        orgId,
        vehicleId: vehicle._id,
        decisionNow: decision.now,
        decision,
      })),
  );
  await assertPostingAllowed(ctx, orgId, decision.now);
}

export async function recoverReviewedCashDeal(ctx: MutationCtx, spec: RecoverySpec) {
  try {
    const now = Date.now();
    const state = await readCase(ctx, spec, now);
    const { app, auth, decision, deposit, forfeited, orgId, root, vehicle } = state;
    const { reversalNumber, finance, depositSource } = await verifyState(ctx, state);
    if (reversalNumber) return { status: "ALREADY_RECOVERED" as const, reversalNumber };
    await assertRecoveryAvailable(ctx, state);
    const before = await readRecoveryBalanceProof(ctx, orgId, now, spec.historicalDate);
    const reversal = await reverseAccountingEvent(ctx, {
      originalEventId: forfeited._id,
      orgId,
      actorId: auth.user._id,
      reversalDate: now,
      idempotencyKey: cashDepositRecoveryKey(deposit._id),
      reason: "SCRUM-1170 restore original customer deposit",
      cashDepositRecovery: true,
    });
    requireCase(!reversal.alreadyReversed);

    const status = "UNDER_REVIEW";
    await ctx.db.patch(app._id, {
      status,
      updatedAt: now,
      creditDecision: creditDecisionForStatus(status),
      handoverStatus: handoverStatusForFacts({ ...app, status }),
      settlementStatus: "NOT_READY",
      cancelledAt: undefined,
      cancelledBy: undefined,
      cancellationReason: undefined,
      approvedAt: undefined,
      approvedBy: undefined,
      approvedAsOwnerSelf: undefined,
    });
    await ctx.db.patch(deposit._id, {
      status: "HELD",
      releasedAmountMinor: undefined,
      forfeitedAmountMinor: undefined,
      resolvedBy: undefined,
      resolvedAt: undefined,
      resolutionReason: undefined,
      resolutionTreatment: undefined,
      resolutionSaleId: undefined,
    });
    requireCase(await reinstateDirectDepositHold(ctx, { orgId, depositId: deposit._id }));
    const intent: RestorationIntent = {
      kind: "SCRUM1170_CANCELLED_CASH_DEAL",
      applicationId: app._id,
      depositId: deposit._id,
      rootId: root._id,
      cancelledAt: spec.cancelledAt,
      reversalId: reversal.reversalEventId,
    };
    const execution = {
      decision,
      intent,
      vehicleId: vehicle._id,
      createdBy: auth.user._id,
    };
    const hold = await restoreCommitment(ctx, {
      ...execution,
      source: depositSource,
    });
    requireCase(hold.decision === "RESTORED" && hold.opened === "SUCCESSOR");
    const deal = await restoreCommitment(ctx, {
      ...execution,
      source: finance,
    });
    requireCase(deal.decision === "RESTORED" && deal.opened === "JOINED" && deal.rootId === hold.rootId);

    await syncVehicleHoldStatus(ctx, vehicle._id, auth.user._id, {
      exactDepositReader: true,
    });
    await assertQuoteDepositConservation(ctx, {
      quoteId: app.quoteId,
      currency: RECOVERY_CURRENCY,
    });
    await ctx.db.insert("applicationStatusLog", {
      orgId,
      applicationId: app._id,
      changedBy: auth.user._id,
      changedAt: now,
      fromStatus: "CANCELLED",
      toStatus: status,
      note: cashDepositRecoveryKey(deposit._id),
    });

    const current = await readCase(ctx, spec, now);
    const verified = await verifyState(ctx, current);
    const after = await readRecoveryBalanceProof(ctx, orgId, now, spec.historicalDate);
    requireCase(
      verified.reversalNumber &&
        current.voucher._id === state.voucher._id &&
        current.payment._id === state.payment._id &&
        JSON.stringify(before) === JSON.stringify(after),
    );
    await writeAuditLog(ctx, auth.user, {
      action: "SCRUM1170_RECOVER_CASH_DEAL",
      orgId,
      targetTable: "financeApplications",
      targetId: app._id,
      before: {
        status: app.status,
        approvedBy: app.approvedBy,
        approvedAt: app.approvedAt,
        cancellation: app.cancellationReason,
        depositStatus: deposit.status,
        rootId: root._id,
        liquidity: before,
      },
      after: {
        status,
        depositId: deposit._id,
        voucherId: state.voucher._id,
        originalPaymentId: state.payment._id,
        rootId: deal.rootId,
        reversalId: reversal.reversalEventId,
        assessedAt: now,
        liquidity: after,
      },
    });
    return {
      status: "RECOVERED" as const,
      reversalNumber: verified.reversalNumber,
    };
  } catch (error) {
    return refuseRecovery(error);
  }
}

export const recover = mutation({
  args: { confirm: v.literal("SCRUM-1170") },
  returns: v.object({
    status: v.union(v.literal("RECOVERED"), v.literal("ALREADY_RECOVERED")),
    reversalNumber: v.string(),
  }),
  handler: async (ctx) => {
    try {
      return await recoverReviewedCashDeal(ctx, readConfiguredRecovery());
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      return refuseRecovery(error);
    }
  },
});
