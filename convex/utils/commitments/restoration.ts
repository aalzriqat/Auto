/** The restoration decision (pure read side of `restoreCommitment`). */

import {
  AuthorityDecisionContext,
  requireCanonicalAuthority,
  resolveLineageTip,
} from "../commitmentKernel";
import { resolveCanonicalBinding, SourceRef } from "../commitmentSources";
import {
  hasPendingDisposition,
  hasPendingDispositionExceptSale,
} from "../depositCancellationPending";
import { Doc, Id } from "../../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../../_generated/server";
import type { RestorationIntent } from "../../commitments";
import { resolveOwnership } from "./ownership";
import { cashDepositRecoveryKey } from "../cashDepositRecoveryLedger";

export type CancelledCashDealRecoveryIntent = {
  kind: "SCRUM1170_CANCELLED_CASH_DEAL";
  applicationId: Id<"financeApplications">;
  depositId: Id<"deposits">;
  rootId: Id<"commitmentRoots">;
  cancelledAt: number;
  reversalId: Id<"accountingEvents">;
};

/**
 * What the authority decided about a restoration. **Writes nothing.**
 *
 * ⚠️ TYPED, BECAUSE THE CALLER MUST BE ABLE TO TELL THESE APART. Once the
 * reversal journal has posted, a vehicle-authority outcome is no longer an
 * accounting failure, and reporting it as one is how a legitimate business
 * result ends up in an outbox `lastError` looking like a transient fault.
 */
export type RestorationDecision =
  /**
   * The source episode is still ACTIVE — there is nothing to restore.
   *
   * Returned rather than throwing so a reversal that runs twice is idempotent,
   * and rather than attaching so a retry cannot mint a duplicate ACTIVE claim
   * for the same evidence on the same car.
   */
  | {
      decision: "ALREADY_LIVE";
      rootId: Id<"commitmentRoots">;
      claimId: Id<"vehicleCommitmentClaims">;
    }
  /** The lineage tip is still OPEN — rejoin it rather than succeeding it. */
  | { decision: "JOIN_LINEAGE"; rootId: Id<"commitmentRoots"> }
  /** The tip is terminal and the car is free: open the next generation. */
  | { decision: "OPEN_SUCCESSOR"; predecessor: Doc<"commitmentRoots"> }
  /** Another deal legitimately holds the car. */
  | { decision: "RIVAL"; rivalRootId: Id<"commitmentRoots"> }
  /**
   * Two OPEN roots on one car — corrupt state, not a tie to be broken.
   *
   * The count travels with the decision so the caller can report HOW MANY
   * without taking its own ownership reading. A second read for a REPORT is
   * how a second read for a DECISION gets added later — which is exactly the
   * defect this round closed in `settleOneReversalSource`.
   */
  | { decision: "AMBIGUOUS"; openRootCount: number }
  /** Legacy or inconsistent lineage, or an intent that does not match. */
  | { decision: "REFUSE"; reason: string };

/** The result of actually executing a restoration. */
export type RestorationOutcome =
  | {
      decision: "RESTORED";
      rootId: Id<"commitmentRoots">;
      claimId: Id<"vehicleCommitmentClaims">;
      /** Whether a successor generation was opened, or the tip was rejoined. */
      opened: "SUCCESSOR" | "JOINED";
    }
  /**
   * ⚠️ THERE IS NO `INCONSISTENT` VARIANT, AND ITS ABSENCE IS THE CONTRACT
   * (SCRUM-208 c16000).
   *
   * A post-write invariant failure is not a value this function can return,
   * because returning one is what let a half-restoration commit: the successor
   * root and claim were already written when the check ran, and reporting the
   * contradiction left them in the database with a truthful audit row beside
   * them. Truthful, and still contradictory ownership.
   *
   * It now THROWS, so the enclosing mutation rolls the whole attempt back.
   * That is safe here — and was NOT safe under the topology the removed note
   * described — because neither production caller absorbs it:
   * `performAuthoritySettlement` is its own registered mutation with no
   * enclosing `try`/`catch`, and the synchronous cancellation path has none
   * either. `drainEntries`' per-row catch wraps posting, not settlement.
   *
   * The split is binding:
   *   pre-write data contradiction  → typed BLOCKED_INCONSISTENT outcome
   *   post-write invariant failure  → throw → rollback
   */
  | Exclude<RestorationDecision, { decision: "JOIN_LINEAGE" } | { decision: "OPEN_SUCCESSOR" }>;

/**
 * SCRUM-208 — MAY THIS EVIDENCE CONTINUE THIS FINISHED DEAL? **Writes nothing.**
 *
 * The restoration counterpart to `resolveActingRoot`: one place that decides,
 * returning an explicit decision rather than a nullable value a caller reads
 * as "then open one". It is a pure resolver so it can be tested directly —
 * a root-WRITING helper cannot be, because testing one proves a path exists
 * that bypasses the door.
 *
 * The rules, in order:
 *
 * 1. **The evidence must already hold a CURRENT episode.** `NEW` is first
 *    acquisition and can never be restoration: accepting it would let a
 *    restoration open a root with no provenance back to what was reversed,
 *    and every later check would find that root perfectly well-formed.
 * 2. **The principal is proven against the lineage**, not against whoever is
 *    presenting the evidence.
 * 3. **The tip is resolved MAX-GENERATION-FIRST.** An OPEN root below a later
 *    terminal generation is corruption, not a tip.
 * 4. **The intent must name the exact reason this root ended** — the exact
 *    sale that consumed it, or the exact episode whose release ended it.
 *    "Some sale was cancelled" would let any cancellation in the dealership
 *    restore any root.
 * 5. **A rival never has its vehicle taken.** If another deal holds the car,
 *    the money still goes back but the vehicle does not move.
 */
export async function resolveRestorationDecision(
  ctx: MutationCtx,
  args: {
    decision: AuthorityDecisionContext;
    /** The exact source row — a sliced deposit names its hold row. */
    source: SourceRef;
    vehicleId: Id<"vehicles">;
    intent: RestorationIntent;
  }
): Promise<RestorationDecision> {
  const { decision, source, vehicleId, intent } = args;
  requireCanonicalAuthority(decision);

  // ⚠️ ONE BINDING, WALKED FROM THE SOURCE ROW. The caller names a source and
  // a car; everything else — the episode, the root, the lineage, the principal
  // and the defining evidence — is read from the database. There is no second
  // identity to disagree with the first.
  const bound = await resolveCanonicalBinding(ctx, decision, { source, vehicleId });
  if (!bound.ok) return { decision: "REFUSE", reason: bound.reason };
  const { binding } = bound;

  if (intent.kind === "SCRUM1170_CANCELLED_CASH_DEAL") {
    const [reversal, cancellation] = await Promise.all([
      ctx.db.get(intent.reversalId),
      ctx.db.query("applicationStatusLog").withIndex("by_application", q =>
        q.eq("applicationId", intent.applicationId)).order("desc").first(),
    ]);
    const namedSource = source.kind === "FINANCE"
      ? source.applicationId === intent.applicationId
      : source.kind === "DEPOSIT" && source.depositId === intent.depositId && source.holdId === undefined;
    if (!namedSource || reversal?.orgId !== decision.orgId || reversal.status !== "POSTED" ||
        reversal.eventType !== "JOURNAL_REVERSAL" || reversal.idempotencyKey !== cashDepositRecoveryKey(intent.depositId) ||
        reversal.sourceType !== "deposits" || reversal.sourceId !== intent.depositId ||
        cancellation?.orgId !== decision.orgId || cancellation.fromStatus !== "APPROVED" ||
        cancellation.toStatus !== "CANCELLED" || cancellation.changedAt !== intent.cancelledAt) {
      return { decision: "REFUSE", reason: "the exact cash-deal recovery evidence is unavailable" };
    }
  }

  const tip = await resolveLineageTip(ctx, decision, binding.root.lineageRootId!);
  if (tip.kind === "CORRUPT") {
    return { decision: "REFUSE", reason: `the deal's history is inconsistent (${tip.reason})` };
  }
  if (intent.kind === "SCRUM1170_CANCELLED_CASH_DEAL" &&
      tip.root._id !== intent.rootId &&
      (!tip.isOpen || tip.root.restoredFromRootId !== intent.rootId)) {
    return { decision: "REFUSE", reason: "the released cash deal is no longer the predecessor" };
  }
  if (String(tip.root.vehicleId) !== String(vehicleId)) {
    return { decision: "REFUSE", reason: "that evidence belongs to a different vehicle's deal" };
  }
  if (String(tip.root.customerId) !== String(binding.customerId)) {
    return {
      decision: "REFUSE",
      reason: "that record belongs to a different customer than the deal it names",
    };
  }

  /**
   * Did this deal end for the exact reason the caller gave?
   *
   * ⚠️ SCRUM-208 c15808 — A CANCELLED SALE IS A FACT ABOUT THE ROOT, NOT THE
   * EPISODE. This asked `claim.status === "CONSUMED" && claim.consumedBySaleId
   * === saleId`, a state real finalization never produces: `consumeRootForSale`
   * patches the ROOT and nothing else, and Phase 2's certified F.12 pins that
   * deliberately — completing a deal must not become one write per episode. So
   * every claim on a completed sale is still ACTIVE, this predicate was false
   * for every real cancellation, and restoration could not have restored
   * anything. The fixtures that made it pass were hand-patching the claim into
   * a shape production has no writer for.
   *
   * Invariant I10 at the top of this file already says which row is
   * authoritative: a claim pointing at a non-OPEN root is stale bookkeeping,
   * not ownership. The ROOT carries the sale.
   *
   * An ordinary release is a different fact and stays claim-level: releasing
   * ONE piece of evidence ends that evidence and nothing else, and the deal may
   * legitimately still be open on another basis.
   */
  const endingProof = (
    claim: Doc<"vehicleCommitmentClaims">,
    root: Doc<"commitmentRoots">
  ): { ok: true } | { ok: false; reason: string } => {
    if (intent.kind === "SALE_CANCELLED") {
      if (root.status !== "CONSUMED") {
        return { ok: false, reason: "that deal was not completed into a sale" };
      }
      if (String(root.consumedBySaleId ?? "") !== String(intent.saleId)) {
        return { ok: false, reason: "that sale is not the one this deal was completed into" };
      }
      return { ok: true };
    }
    if (intent.kind === "SCRUM1170_CANCELLED_CASH_DEAL") {
      return root._id === intent.rootId && root.status === "RELEASED" &&
        root.closedAt === intent.cancelledAt && root.closedReason === "finance application cancelled" &&
        claim.status === "ACTIVE"
        ? { ok: true }
        : { ok: false, reason: "the cancelled cash-deal predecessor does not match" };
    }
    if (claim.status !== "RELEASED") {
      return { ok: false, reason: "that evidence was not released" };
    }
    return { ok: true };
  };

  // ⚠️ THE POINTER NAMES A LIVE EPISODE — this is a replay, not a restoration.
  //
  // Claim status alone proves nothing, so the replay answer requires the whole
  // chain: the named episode is ACTIVE, its root is OPEN and is the validated
  // tip, the SOURCE is still live, and the predecessor it succeeded is the
  // episode the caller's intent actually names. A caller naming the wrong sale
  // is refused here rather than handed "already done".
  /**
   * How many successors this episode already has, tenant-scoped and exact.
   *
   * ⚠️ RUN ON BOTH BRANCHES. A first version probed only when the pointer
   * named a TERMINAL episode, so once the pointer had moved to a live
   * successor a SECOND successor branching from the same predecessor was
   * invisible and the replay path reported success over corrupt state.
   */
  const successorsOf = async (claimId: Id<"vehicleCommitmentClaims">) =>
    await ctx.db
      .query("vehicleCommitmentClaims")
      .withIndex("by_org_restored_from", (q) =>
        q.eq("orgId", decision.orgId).eq("restoredFromClaimId", claimId)
      )
      .take(2);

  const branched = {
    decision: "REFUSE" as const,
    reason: "this evidence has been reinstated more than once, which is inconsistent state",
  };

  // ⚠️ THE TERMINAL FACT IS TESTED FIRST, AND THE REPLAY IS THE EXCEPTION.
  //
  // Keying this branch on `claim.status === "ACTIVE"` was wrong twice over.
  // Under c15808 the predecessor of a cancelled sale IS ACTIVE, so the live
  // branch swallowed the ordinary case; and keying it on the root instead
  // would refuse a genuinely RELEASED episode sitting on a still-OPEN root —
  // one basis of several ending, which is a lawful JOIN_LINEAGE.
  //
  // So the question is neither: does THIS record carry the ending the caller
  // named? If it does, this is a restoration. If it does not, the one lawful
  // way that happens is a REPLAY — the restoration already ran, the maintained
  // pointer moved onto the successor episode, and the ending now sits on its
  // predecessor.
  const proof = endingProof(binding.claim, binding.root);
  if (!proof.ok) {
    const predecessorId = binding.claim.restoredFromClaimId;
    // Not terminal, and not a successor either: nothing here ended for the
    // reason given. Reported with the ending's own reason rather than as a
    // replay, so whoever hits it is not sent looking for corruption — except
    // for the one case where a plainer answer exists. A live episode on a live
    // deal is not "that evidence was not released"; it is evidence that never
    // stopped holding the car, and saying so is what a person can act on.
    if (!predecessorId) {
      return binding.claim.status === "ACTIVE" && binding.root.status === "OPEN"
        ? { decision: "REFUSE", reason: "that evidence is still live and has nothing to restore" }
        : { decision: "REFUSE", reason: proof.reason };
    }
    if ((await successorsOf(predecessorId)).length > 1) return branched;

    const predecessor = await ctx.db.get(predecessorId);
    if (!predecessor || String(predecessor.orgId) !== String(decision.orgId)) {
      return { decision: "REFUSE", reason: "the episode this one succeeded no longer exists" };
    }
    const predecessorRoot = await ctx.db.get(predecessor.rootId);
    if (!predecessorRoot || String(predecessorRoot.orgId) !== String(decision.orgId)) {
      return { decision: "REFUSE", reason: "the deal this evidence succeeded no longer exists" };
    }
    // ⚠️ SAME LINEAGE, PROVEN. Two roots that merely both lack a lineage id
    // are not thereby related: `undefined === undefined` would marry two
    // unrelated deals, which is the exact shape `attachEpisode` refuses.
    if (
      predecessorRoot.lineageRootId === undefined ||
      binding.root.lineageRootId === undefined ||
      String(predecessorRoot.lineageRootId) !== String(binding.root.lineageRootId)
    ) {
      return {
        decision: "REFUSE",
        reason: "the deal's history is inconsistent (a successor left its lineage)",
      };
    }
    // ⚠️ INTENT FIRST, AND ITS OWN REASON. Naming the wrong sale is a
    // different failure from a stale episode, and reporting it as the latter
    // would send whoever hit it looking for corruption that is not there.
    const predecessorProof = endingProof(predecessor, predecessorRoot);
    if (!predecessorProof.ok) {
      return { decision: "REFUSE", reason: predecessorProof.reason };
    }

    const proven =
      binding.live &&
      binding.root.status === "OPEN" &&
      String(binding.root._id) === String(tip.root._id);
    if (proven) {
      return { decision: "ALREADY_LIVE", rootId: binding.root._id, claimId: binding.claim._id };
    }
    return {
      decision: "REFUSE",
      reason:
        "this evidence has already been reinstated, and its current episode no longer holds this vehicle",
    };
  }

  // ⚠️ AN EPISODE IS SUCCEEDED ONCE — EXACT, TENANT-SCOPED UNIQUENESS PROBE.
  //
  // `.first()` on the bare `by_restored_from` could not do this job twice
  // over: a corrupt foreign-tenant row ordered first HIDES a valid same-tenant
  // successor, and one row cannot reveal that TWO successors branch from the
  // same predecessor.
  const successors = await successorsOf(binding.claim._id);
  if (successors.length > 1) return branched;
  if (successors.length === 1) {
    // The pointer still names the terminal predecessor while a successor
    // exists: the two disagree, and the honest answer is neither of them.
    return {
      decision: "REFUSE",
      reason:
        "this evidence has already been reinstated, and its current episode no longer holds this vehicle",
    };
  }

  // I1 — one physical vehicle, at most one OPEN root. Checked against the
  // VEHICLE, not the lineage: a rival deal is a different lineage entirely.
  //
  // ⚠️ BEFORE THE JOIN DECISION. One valid open lineage plus a second OPEN
  // root on the same car is corruption, and joining the first while the second
  // exists would quietly bless it.
  const ownership = await resolveOwnership(ctx, decision.orgId, tip.root.vehicleId);
  if (ownership.kind === "AMBIGUOUS") {
    return { decision: "AMBIGUOUS", openRootCount: ownership.roots.length };
  }

  if (tip.isOpen) {
    if (ownership.kind !== "OWNED" || String(ownership.root._id) !== String(tip.root._id)) {
      return {
        decision: "REFUSE",
        reason: "the deal's records disagree about which root holds this vehicle",
      };
    }
    return { decision: "JOIN_LINEAGE", rootId: tip.root._id };
  }

  if (ownership.kind === "OWNED") return { decision: "RIVAL", rivalRootId: ownership.root._id };

  return { decision: "OPEN_SUCCESSOR", predecessor: tip.root };
}

/**
 * SCRUM-712 — may a restoration proceed past the car's undecided deposit shares?
 * The cancellation's own restoration (SALE_CANCELLED) is exempt from the shares
 * of the sale it is restoring — every instalment of it, not just the deposit being
 * restored; a share of any OTHER sale refuses. Evaluated BEFORE the first write of
 * a restoration: a refusal after `makeSourceLive` would commit a live deposit with
 * no root and report it as lawful (F1).
 */
export async function pendingBlocksRestoration(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  vehicleId: Id<"vehicles">,
  intent: RestorationIntent
): Promise<boolean> {
  return intent.kind === "SALE_CANCELLED"
    ? await hasPendingDispositionExceptSale(ctx, orgId, vehicleId, intent.saleId)
    : await hasPendingDisposition(ctx, orgId, vehicleId);
}
