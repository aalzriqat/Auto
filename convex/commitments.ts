/**
 * SCRUM-195 — THE VEHICLE COMMITMENT AUTHORITY.
 *
 * Who holds a physical car, on the strength of what evidence, and under which
 * deal. This module is the ONLY place those questions are answered.
 *
 * ## Why this exists at all
 *
 * Before it, a cancelled sale restored the customer's MONEY and nothing held
 * the car: no claim, no root, no acquirability check. A rival could take a
 * vehicle the original customer had already paid on, and every control agreed
 * the books were fine — because they were. The money simply never moved.
 *
 * ## The two rules that shape this file (owner rulings c15584 / c15586)
 *
 * **M1 — ACQUISITION TAKES A ROOT, NEVER A HINT.** The previous attempt spread
 * the question "which root does this belong to?" across six independent
 * writers, three of which could arrive with no lineage at all and silently
 * degraded that into "open a new root". One physical car ended up with two
 * roots. So the decision lives in exactly one function, `resolveActingRoot`,
 * and it returns an EXPLICIT decision — JOIN, OPEN_NEW or REFUSE. There is no
 * null that quietly means "create one".
 *
 * **M2 — EVIDENCE IS TAGGED, CARRIED, AND NEVER RE-DERIVED.** The same attempt
 * hardcoded `kind: "DEPOSIT"` in three writers, so a reservation's own deposit
 * came back as a DEPOSIT-kind claim on RESERVATION evidence. Evidence is now a
 * tagged union that travels with the operation; a restoration carries its
 * predecessor's tag rather than assuming a default.
 *
 * ## Invariants (c15584 §1). Each is enforced HERE, not assumed by callers.
 *
 *   I1  one physical vehicle → at most one OPEN root
 *   I2  root identity is server-owned, never (customerId, vehicleId)
 *   I3  `quoteId` is lineage PROOF, not identity
 *   I5  a claim row is ONE acquisition episode
 *   I6  CONSUMED / RELEASED are terminal FOREVER
 *   I7  a reacquisition is a NEW row on the same root + vehicle + evidence,
 *       carrying a typed predecessor link
 *   I10 a claim pointing at a non-OPEN root is stale bookkeeping, not ownership
 *
 * The claim insert and the root CONSUMED/RELEASED writers are in
 * `utils/commitmentWriters.ts`; the read helpers are in `utils/commitments/`.
 */

import { ConvexError } from "convex/values";
import { assertAcquisitionTargetLive } from "./utils/vehicleLiveness";
import { AuthorityDecisionContext } from "./utils/commitmentKernel";
import {
  repointSourceToClaim,
  resolveCanonicalBinding,
  SourceRef,
  stampAcquisitionPointer,
} from "./utils/commitmentSources";
import { Doc, Id } from "./_generated/dataModel";
import { MutationCtx } from "./_generated/server";
import type { CommitmentLineage } from "./utils/commitments/ownership";
import type { CommitmentEvidence } from "./utils/commitments/evidence";
import { resolveActingRoot, throwRefusal } from "./utils/commitments/actingRoot";
import { attachEpisode } from "./utils/commitmentWriters";
import {
  pendingBlocksRestoration,
  resolveRestorationDecision,
} from "./utils/commitments/restoration";
import type { RestorationOutcome } from "./utils/commitments/restoration";
import { COMMITMENT_MESSAGES } from "./utils/commitments/messages";

// ─────────────────────────────────────────────────────────────────────────────
// Writing the authority.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Why a restoration believes it is entitled to continue a finished deal.
 *
 * ⚠️ EXACT, NOT CATEGORICAL. "A sale was cancelled" is not a reason to restore
 * THIS deal — "the exact sale that consumed THIS root was cancelled" is. The
 * same holds for a released root and the exact episode whose end released it.
 * Without the exact reference, any cancellation anywhere in the dealership
 * would satisfy a restoration of any root.
 */
export type RestorationIntent =
  /** The exact sale that consumed the root has been cancelled. */
  | { kind: "SALE_CANCELLED"; saleId: Id<"sales"> }
  /**
   * The exact source episode whose release ended the root is reinstated.
   *
   * ⚠️ NOT CONNECTED TO ANY PRODUCTION DOOR, AND NOT REACHABLE BY REAL DATA.
   *
   * This branch requires `claim.status === "RELEASED"`, and NOTHING in
   * production writes a claim status at all: episodes are insert-only and
   * Phase 2 terminalizes the ROOT, deliberately. So the precondition cannot be
   * satisfied outside a test that patches the row by hand.
   *
   * The resolver logic is exercised by `commitmentLineage.test.ts`, and those
   * are legitimate unit tests of a pure function — but they must NOT be read
   * as evidence that this branch is production-ready. Whoever wires the first
   * caller has to decide what writes a RELEASED claim, and
   * `scripts/commitmentWriteGuard.test.ts` fails the moment a second
   * production file constructs this intent, so that wiring is a deliberate act
   * rather than an assumption inherited from a green suite.
   *
   * (Recorded after Sonnet MAX flagged it against 6f7d1b5c3: exactly the
   * "coverage that proves nothing about production" pattern that blocked the
   * previous head, isolated here to a dormant branch instead of the live one.)
   */
  | { kind: "SOURCE_EPISODE_REINSTATED" }
  | {
      kind: "SCRUM1170_CANCELLED_CASH_DEAL";
      applicationId: Id<"financeApplications">;
      depositId: Id<"deposits">;
      rootId: Id<"commitmentRoots">;
      cancelledAt: number;
      reversalId: Id<"accountingEvents">;
    };

/**
 * How a root is being opened. **Server-derived, never caller-supplied.**
 *
 * ⚠️ THIS IS A PARAMETER OF THE ONE INSERT SITE, NOT A SECOND WRITER. The
 * first version of this work added `openSuccessorRoot` with its own
 * `ctx.db.insert("commitmentRoots", …)`, which re-created exactly the defect
 * M1 exists to prevent: the question "may a root be created here" answered in
 * two places instead of one. A successor is a different SHAPE of opening, not
 * a different opener.
 */
type RootOpening =
  | { kind: "ORIGIN" }
  | { kind: "SUCCESSOR"; predecessor: Doc<"commitmentRoots"> };

async function openRoot(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    customerId: Id<"customers">;
    createdBy: Id<"users">;
    lineage: CommitmentLineage;
    /** ORIGIN unless a restoration decision said otherwise. */
    opening?: RootOpening;
  }
): Promise<Id<"commitmentRoots">> {
  const opening: RootOpening = args.opening ?? { kind: "ORIGIN" };

  if (opening.kind === "SUCCESSOR") {
    const { predecessor } = opening;
    // Belt and braces on a decision `resolveRestorationDecision` already made.
    // These are `Error`, not `ConvexError`: reaching them means a caller
    // bypassed the resolver, which is a programming fault and not something to
    // explain to a salesperson.
    if (predecessor.lineageRootId === undefined || predecessor.lineageGeneration === undefined) {
      throw new Error(`root ${predecessor._id} has no lineage identity to succeed`);
    }
    if (predecessor.status === "OPEN") {
      throw new Error(
        `root ${predecessor._id} is still OPEN — a live root is not succeeded, it is resolved`
      );
    }
    // ⚠️ THE PRINCIPAL IS CARRIED, NEVER RE-DERIVED. A restoration that adopts
    // whoever is presenting the evidence is how one customer's money becomes
    // another customer's deal.
    if (String(predecessor.customerId) !== String(args.customerId)) {
      throw new Error(
        `successor principal does not match predecessor ${predecessor._id}`
      );
    }
    if (String(predecessor.vehicleId) !== String(args.vehicleId)) {
      throw new Error(`successor vehicle does not match predecessor ${predecessor._id}`);
    }
  }

  // ⚠️ SCRUM-208 — A SUCCESSOR'S ROOT IDENTITY IS COPIED FROM THE TIP, NOT
  // FROM THE CALLER'S LINEAGE PROOF.
  //
  // `args.lineage` is what the OPERATION presented to prove which deal it
  // belongs to. Letting it fill `headQuoteId` / `originReservationId` on a
  // successor would let dormant evidence — a months-old deposit being
  // reinstated — silently re-head the deal onto whatever quote it happened to
  // carry. Root identity survives succession unchanged; only the separately
  // validated adoption path may ever move the quote head.
  //
  // The new EPISODE still carries its own evidence and its own quote, which is
  // claim-level and is exactly where operation-specific facts belong.
  const identity =
    opening.kind === "SUCCESSOR"
      ? {
          customerId: opening.predecessor.customerId,
          ...(opening.predecessor.headQuoteId
            ? { headQuoteId: opening.predecessor.headQuoteId }
            : {}),
          ...(opening.predecessor.originReservationId
            ? { originReservationId: opening.predecessor.originReservationId }
            : {}),
          lineageRootId: opening.predecessor.lineageRootId,
          lineageGeneration: opening.predecessor.lineageGeneration! + 1,
          restoredFromRootId: opening.predecessor._id,
        }
      : {
          customerId: args.customerId,
          ...(args.lineage.quoteId ? { headQuoteId: args.lineage.quoteId } : {}),
          ...(args.lineage.reservationId
            ? { originReservationId: args.lineage.reservationId }
            : {}),
          lineageGeneration: 0,
        };

  const rootId = await ctx.db.insert("commitmentRoots", {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    status: "OPEN",
    openedAt: Date.now(),
    openedBy: args.createdBy,
    ...identity,
  });

  // A successor already carries its lineage from the predecessor; only an
  // origin has to point at itself, and only an origin gets the self-patch.
  if (opening.kind === "SUCCESSOR") return rootId;

  // ⚠️ SCRUM-208 — ONE CANONICAL ORIGIN REPRESENTATION, WRITTEN BEFORE COMMIT.
  //
  // A lineage origin points at ITSELF, which cannot be expressed in the insert
  // because the id does not exist until the insert returns. The self-patch is
  // safe because a Convex mutation is ONE transaction: no reader ever observes
  // the row between the two writes.
  //
  // ⚠️ THAT IS AN ATOMICITY CLAIM ABOUT THESE TWO WRITES, AND NOTHING WIDER.
  // This comment used to end "and if anything later in this mutation throws,
  // neither write lands." That is true only of a caller that lets the throw
  // escape. The deferred restoration path runs inside
  // `accountingOutbox.drainEntries`'s per-row `try`/`catch`, which absorbs the
  // throw and lets the mutation COMMIT — so a later failure there leaves this
  // root behind rather than un-writing it. See the contract note on
  // `restoreAuthorityAfterReversal`.
  //
  // ⚠️ IT IS NOT LEFT ABSENT FOR A READER TO NORMALIZE TO "SELF". A missing
  // `lineageRootId` is the LEGACY signal and must keep failing closed; if new
  // roots also shipped without it, that signal would be worthless and every
  // reader would need to guess which kind of missing it was looking at.
  //
  // Written for legacy and canonical organizations alike. It costs nothing on
  // the legacy path — `resolveOwnership` provably never reads these fields —
  // and it means the SCRUM-201 backfill only ever has to reach rows that
  // predate this code, rather than chasing a moving target.
  await ctx.db.patch(rootId, { lineageRootId: rootId });
  return rootId;
}

/**
 * THE DOOR. Decide the root, then open the episode — or refuse.
 *
 * This is what the six acquisition writers call. None of them decides a root,
 * and none of them invents an evidence kind.
 *
 * ⚠️ IT RETURNS THE EPISODE IT CREATED, AND THAT IS LOAD-BEARING. A writer that
 * also records a `depositVehicleHolds` row must stamp that row with the claim
 * this acquisition opened, so the hold's provenance is a POINTER rather than
 * something later rediscovered by walking history. Throwing the claim id away
 * here is what forced the old `evidenceForDepositHold` to read every episode
 * sharing a deposit and a car in order to answer a question this call already
 * knew the answer to.
 */
export async function acquireVehicle(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    customerId: Id<"customers">;
    createdBy: Id<"users">;
    evidence: CommitmentEvidence;
    lineage: CommitmentLineage;
    refusalMessage?: string;
    predecessor?: Doc<"vehicleCommitmentClaims">;
    /** A car document the caller already loaded: the liveness check then reads nothing. */
    vehicle?: Doc<"vehicles">;
  }
): Promise<{ rootId: Id<"commitmentRoots">; claimId: Id<"vehicleCommitmentClaims"> }> {
  // SCRUM-641 (D-35): no authority opens on a soft-deleted car, whichever door called; see vehicleLiveness.ts.
  await assertAcquisitionTargetLive(ctx, args);
  const acting = await resolveActingRoot(ctx, {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    lineage: args.lineage,
    // The customer this acquisition is FOR is already known here, and is the
    // same value the new root would be opened under.
    actingCustomerId: args.customerId,
    refusalMessage: args.refusalMessage,
  });
  if (acting.decision === "REFUSE") throwRefusal(acting);

  return await executeAcquisition(ctx, {
    ...args,
    target:
      acting.decision === "JOIN" || acting.decision === "ADOPT_RESERVATION"
        ? { kind: "JOIN", rootId: acting.rootId }
        : { kind: "ORIGIN" },
    adoptReservation: acting.decision === "ADOPT_RESERVATION",
    // First acquisition, always: this door has no predecessor source to
    // repoint, so the pointer is derived from the evidence and a sliced
    // deposit is left for the writer that creates its hold row.
    pointerPolicy: { kind: "INITIAL" },
  });
}

/**
 * SCRUM-208 — THE ONE EXECUTOR. **Unexported, deliberately.**
 *
 * Open-or-join, then attach, in one transaction. Both doors converge here:
 * `acquireVehicle` after `resolveActingRoot`, `restoreCommitment` after
 * `resolveRestorationDecision`.
 *
 * ⚠️ THE SUCCESSOR SHAPE IS NOT REACHABLE FROM THE EXPORTED API. A first
 * attempt put an optional `successorOf` on `acquireVehicle` itself, with a
 * comment saying only `restoreCommitment` would supply it. A comment is not an
 * enforcement boundary: any backend caller could have passed a terminal root
 * with unrelated evidence and reached successor creation without ever going
 * through the restoration resolver. Module privacy is the boundary; the
 * comment was only ever a wish.
 *
 * ⚠️ AND THE CLAIM IS NOT OPTIONAL. Because attachment happens here, in the
 * same transaction as the opening, a root cannot commit without its episode.
 */
async function executeAcquisition(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    customerId: Id<"customers">;
    createdBy: Id<"users">;
    evidence: CommitmentEvidence;
    lineage: CommitmentLineage;
    predecessor?: Doc<"vehicleCommitmentClaims">;
    target:
      | { kind: "JOIN"; rootId: Id<"commitmentRoots"> }
      | { kind: "ORIGIN" }
      | { kind: "SUCCESSOR"; predecessorRoot: Doc<"commitmentRoots"> };
    adoptReservation?: boolean;
    /**
     * ⚠️ WHICH POINTER RULE THIS ACQUISITION IS UNDER — STATED, NEVER INFERRED
     * (SCRUM-208 c16000).
     *
     * The source belongs to this policy rather than sitting beside it as an
     * ambiguous optional, so the two cases cannot be silently conflated: a
     * RESTORATION without an exact source is now a type error rather than a
     * value that quietly falls back to the evidence-derived one.
     *
     * ⚠️ AND IT IS NOT DERIVED FROM `predecessor`. A future acquisition path
     * could legitimately carry a predecessor without meeting restoration's
     * requirement that the source already exists and has been resolved, so
     * inferring the mode from its presence would hand that path restoration's
     * pointer behaviour by accident.
     */
    pointerPolicy:
      | { kind: "INITIAL"; source?: SourceRef }
      | { kind: "RESTORATION"; source: SourceRef };
  }
): Promise<{ rootId: Id<"commitmentRoots">; claimId: Id<"vehicleCommitmentClaims"> }> {
  const rootId =
    args.target.kind === "JOIN"
      ? args.target.rootId
      : await openRoot(ctx, {
          orgId: args.orgId,
          vehicleId: args.vehicleId,
          customerId: args.customerId,
          createdBy: args.createdBy,
          lineage: args.lineage,
          ...(args.target.kind === "SUCCESSOR"
            ? {
                opening: {
                  kind: "SUCCESSOR" as const,
                  predecessor: args.target.predecessorRoot,
                },
              }
            : {}),
        });

  // ⚠️ ADOPTION RE-HEADS THE DEAL, IN ONE PLACE. Once a reservation's deal is
  // continued under a quote, that quote becomes the revision the root is known
  // by — so every later door (a further deposit, a finance application) proves
  // lineage by quote in the ordinary way instead of re-adopting. The
  // conversion happens exactly once, here, and is auditable.
  //
  // ⚠️ RESTORATION NEVER REACHES THIS. `adoptReservation` is set only by
  // `acquireVehicle` from its own ADOPT_RESERVATION decision: dormant evidence
  // may not re-head a deal as a side effect of being reinstated.
  if (args.adoptReservation && args.lineage.quoteId) {
    await ctx.db.patch(rootId, { headQuoteId: args.lineage.quoteId });
  }

  const claimId = await attachEpisode(ctx, {
    orgId: args.orgId,
    rootId,
    vehicleId: args.vehicleId,
    evidence: args.evidence,
    createdBy: args.createdBy,
    quoteId: args.lineage.quoteId ?? null,
    predecessor: args.predecessor,
  });

  // ⚠️ THE POINTER MOVES IN THE SAME TRANSACTION AS THE CLAIM, ON EVERY PATH —
  // not only on restoration. A pointer that appears only after a restoration is
  // absent for every ordinary deal, so the first reader to consult it fails
  // closed on healthy data.
  //
  // ⚠️ BUT THE TWO PATHS NEED DIFFERENT WRITERS, AND ROUTING BOTH THROUGH THE
  // INITIAL STAMPER IS THE DEFECT THIS SPLIT CLOSES (SCRUM-208 c15998/c16000).
  // `stampAcquisitionPointer` deliberately SKIPS a sliced deposit, because at
  // first acquisition the hold row does not exist yet — the deposit writer
  // inserts it moments later already carrying this claim id. That skip is
  // correct for INITIAL and wrong for RESTORATION, where the exact hold has
  // been resolved and is sitting in the source: skipping it left the hold
  // pointing at the terminal predecessor while an ACTIVE successor existed,
  // which the postcondition below then caught as a contradiction — after the
  // root and claim had already been written.
  //
  // Proven on real Convex against 249bea1cb: the zero-share cancellation
  // committed a successor root and claim, reserved the car, and recorded
  // BLOCKED_INCONSISTENT because the pointer had never moved.
  if (args.pointerPolicy.kind === "RESTORATION") {
    // The exact source is mandatory here, and `repointSourceToClaim` re-proves
    // tenant, deposit linkage and vehicle before patching the exact hold — so
    // this is a validated write, not a trusted one.
    await repointSourceToClaim(ctx, {
      orgId: args.orgId,
      source: args.pointerPolicy.source,
      vehicleId: args.vehicleId,
      claimId,
    });
  } else {
    await stampAcquisitionPointer(ctx, {
      orgId: args.orgId,
      source: args.pointerPolicy.source ?? sourceRefOfEvidence(args.evidence),
      vehicleId: args.vehicleId,
      claimId,
    });
  }

  return { rootId, claimId };
}

/** The source a piece of evidence names, without a slice it cannot know yet. */
function sourceRefOfEvidence(evidence: CommitmentEvidence): SourceRef {
  if (evidence.kind === "DEPOSIT") return { kind: "DEPOSIT", depositId: evidence.depositId };
  if (evidence.kind === "FINANCE") return { kind: "FINANCE", applicationId: evidence.applicationId };
  return { kind: "RESERVATION", reservationId: evidence.reservationId };
}

/**
 * SCRUM-208 — THE RESTORATION DOOR. Decide, then execute through `acquireVehicle`.
 *
 * ⚠️ IT DOES NOT OPEN A ROOT ITSELF. Execution goes through `acquireVehicle`,
 * which owns the one call to the one private `openRoot` and which attaches the
 * episode in the same transaction. That is what makes "an OPEN successor with
 * no claim" unreachable rather than merely discouraged — and it is the
 * correction to a first attempt that gave succession its own insert.
 */
export async function restoreCommitment(
  ctx: MutationCtx,
  args: {
    decision: AuthorityDecisionContext;
    /** The exact source row — a sliced deposit names its hold row. */
    source: SourceRef;
    vehicleId: Id<"vehicles">;
    intent: RestorationIntent;
    createdBy: Id<"users">;
  }
): Promise<RestorationOutcome> {
  // ⚠️ SCRUM-712: this door reaches `executeAcquisition` WITHOUT going through
  // `resolveActingRoot`, so it needs its own gate. The one thing it may do is
  // restore the hold of the deposit whose own share is pending (the
  // cancellation's authority restoration, synchronous or deferred); a share of
  // any OTHER sale on the car still refuses.
  const pendingElsewhere = await pendingBlocksRestoration(
    ctx,
    args.decision.orgId,
    args.vehicleId,
    args.intent
  );
  if (pendingElsewhere) {
    return { decision: "REFUSE", reason: COMMITMENT_MESSAGES.pendingDepositDisposition };
  }

  const resolved = await resolveRestorationDecision(ctx, {
    decision: args.decision,
    source: args.source,
    vehicleId: args.vehicleId,
    intent: args.intent,
  });
  if (
    resolved.decision === "REFUSE" ||
    resolved.decision === "RIVAL" ||
    resolved.decision === "AMBIGUOUS" ||
    resolved.decision === "ALREADY_LIVE"
  ) {
    return resolved;
  }

  // Re-resolved rather than carried out of the decision, so the episode and
  // the evidence come from the SAME walk of the same chain.
  const bound = await resolveCanonicalBinding(ctx, args.decision, {
    source: args.source,
    vehicleId: args.vehicleId,
  });
  if (!bound.ok) return { decision: "REFUSE", reason: bound.reason };

  const target =
    resolved.decision === "JOIN_LINEAGE"
      ? ({ kind: "JOIN", rootId: resolved.rootId } as const)
      : ({ kind: "SUCCESSOR", predecessorRoot: resolved.predecessor } as const);

  const { rootId, claimId } = await executeAcquisition(ctx, {
    orgId: args.decision.orgId,
    vehicleId: args.vehicleId,
    // Carried from the lineage the resolver validated, never from the caller.
    customerId: bound.binding.customerId,
    createdBy: args.createdBy,
    // ⚠️ DERIVED FROM THE VALIDATED PREDECESSOR CLAIM, never supplied beside
    // it. Two independently composable identities could name different rows;
    // one identity cannot disagree with itself.
    evidence: bound.binding.evidence,
    // ⚠️ NOT A CALLER INPUT. Root identity is copied from the predecessor and
    // adoption is unreachable from here, so the only thing lineage can still
    // do is set the new EPISODE's quote — and the honest answer to "which
    // quote is this episode on" is the one the episode being continued was on.
    // Taking it from the caller would let whoever happens to be cancelling a
    // sale re-quote somebody else's deal as a side effect of a refund.
    lineage: {
      ...(bound.binding.claim.quoteId ? { quoteId: bound.binding.claim.quoteId } : {}),
    },
    predecessor: bound.binding.claim,
    target,
    // ⚠️ RESTORATION, STATED EXPLICITLY. The source already exists and has
    // just been re-resolved by `resolveCanonicalBinding` above, so the exact
    // pointer — including a sliced deposit's own hold row — must move onto the
    // successor claim inside this transaction.
    pointerPolicy: { kind: "RESTORATION", source: args.source },
  });

  // ⚠️ ONE POSTCONDITION, OVER ALL FOUR FACTS.
  //
  //   the source is live for THIS vehicle
  //   the successor claim is attached
  //   the source pointer names that claim
  //   the root authority is OPEN
  //
  // Re-READ rather than assumed from the writes above: the point of a
  // postcondition is that it observes the state, not the intent that produced
  // it.
  //
  // ⚠️ IT THROWS, AND THE THROW IS THE ROLLBACK (SCRUM-208 c16000).
  //
  // This previously RETURNED an `INCONSISTENT` value, justified by the claim
  // that the deferred caller sits inside `drainEntries`' per-row `try`/`catch`
  // so a throw would be absorbed and commit anyway. That justification
  // described a topology that no longer exists, and it was verified line by
  // line at c15999: the deferred caller is `performAuthoritySettlement`, its
  // OWN registered mutation, with no enclosing catch between its handler and
  // this call; the synchronous caller is the cancellation spine, which has
  // none either. `drainEntries`' catch wraps posting and reversing, not
  // settlement.
  //
  // Reporting instead of raising is what let a half-restoration commit: the
  // successor root and claim are ALREADY WRITTEN by the time this runs, so a
  // returned value leaves them in the database beside a truthful audit row.
  // Truthful, and still contradictory ownership. An uncaught throw un-does all
  // of it.
  //
  // ⚠️ THIS IS NOT A LICENCE TO WRITE FIRST AND CHECK LATER. A KNOWN
  // contradiction is still decided BEFORE the first write and returned as a
  // typed business outcome — see the pre-flight in
  // `restoreAuthorityAfterReversal`. Rollback protects the DATA; the
  // pre-flight protects the AUDIT RECORD. What reaches here is by definition
  // unanticipated, and an unanticipated invariant failure must not commit.
  const after = await resolveCanonicalBinding(ctx, args.decision, {
    source: args.source,
    vehicleId: args.vehicleId,
  });
  if (!after.ok) {
    throw new ConvexError(
      `The restored deal could not be re-read after it was written: ${after.reason}`
    );
  }
  if (
    !after.binding.live ||
    String(after.binding.claim._id) !== String(claimId) ||
    String(after.binding.root._id) !== String(rootId) ||
    after.binding.root.status !== "OPEN"
  ) {
    throw new ConvexError(
      !after.binding.live
        ? "the source record is not live after being restored"
        : String(after.binding.claim._id) !== String(claimId)
          ? "the source record does not name the episode this restoration opened"
          : String(after.binding.root._id) !== String(rootId)
            ? "the episode does not belong to the deal this restoration opened"
            : "the restored deal is not open"
    );
  }

  return {
    decision: "RESTORED",
    rootId,
    claimId,
    opened: resolved.decision === "JOIN_LINEAGE" ? "JOINED" : "SUCCESSOR",
  };
}
