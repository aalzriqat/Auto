/**
 * SCRUM-1120 — authority settlement and restoration after a reversal, moved verbatim
 * from `convex/commitments.ts`.
 */

import { resolveHoldTargetStatus, syncVehicleHoldStatus } from "../depositHelpers";
import {
  AuthorityDecisionContext,
  AuthorityRunContext,
  tryDecisionContext,
} from "../commitmentKernel";
import { resolveCanonicalBinding, SourceRef } from "../commitmentSources";
import { Id } from "../../_generated/dataModel";
import { MutationCtx } from "../../_generated/server";
import type { DeferredAuthorityOutcome } from "./authorityOutcomes";
import { resolveOwnership } from "./ownership";
import { releaseRootIfNoLiveBasis } from "../commitmentWriters";
import { probeCanonicalHold } from "./liveBasis";
import { pendingBlocksRestoration, resolveRestorationDecision } from "./restoration";
import { COMMITMENT_MESSAGES } from "./messages";
import { restoreCommitment } from "../../commitments";

/**
 * Settle the vehicle authority after a reversal has posted. **Never throws.**
 *
 * Uses the certified release machinery rather than a second opinion about
 * liveness: `releaseRootIfNoLiveBasis` already knows that a deposit, a
 * reservation and an in-flight finance application each hold a car, and that
 * releasing one basis does not release the others.
 */
export async function settleAuthorityAfterReversal(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    /** ONE clock reading for the whole decision. */
    decisionNow: number;
    reason: string;
    /** Canonical orgs read the exact ranges. See `hasLiveCommitmentBasis`. */
    decision?: AuthorityDecisionContext;
  }
): Promise<DeferredAuthorityOutcome> {
  const before = await resolveOwnership(ctx, args.orgId, args.vehicleId);
  if (before.kind === "AMBIGUOUS") {
    // ⚠️ LEFT BYTE-IDENTICAL FOR A HUMAN TO REPAIR. Choosing between two OPEN
    // roots is the failure this authority exists to prevent, so it declines —
    // loudly and durably, rather than as a retryable error.
    return {
      outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_AMBIGUOUS",
      detail: `${before.roots.length} open commitment roots on this vehicle`,
    };
  }
  // ⚠️ FREE IS NOT RESTORED. Nothing holds this car and nothing here put
  // anything back — see the taxonomy note on RESTORED.
  if (before.kind === "FREE") {
    return {
      outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS",
      detail: "no commitment root holds this vehicle",
    };
  }

  await releaseRootIfNoLiveBasis(ctx, {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    reason: args.reason,
    decisionNow: args.decisionNow,
    ...(args.decision ? { decision: args.decision } : {}),
  });

  const after = await resolveOwnership(ctx, args.orgId, args.vehicleId);
  if (after.kind === "FREE") {
    return {
      outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS",
      detail: "the deal was closed because nothing still held this vehicle",
    };
  }
  if (after.kind === "AMBIGUOUS") {
    return {
      outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_AMBIGUOUS",
      detail: `${after.roots.length} open commitment roots on this vehicle`,
    };
  }
  // Still held, and legitimately so: something else on this car is still live.
  return { outcome: "ACCOUNTING_REVERSED_NO_AUTHORITY_RIVAL", rootId: after.root._id };
}

/**
 * SCRUM-208 c15808 — THE PRODUCTION RESTORATION SPINE. One entry point, used
 * by BOTH cancellation paths.
 *
 * The lifecycle the owner specified, end to end, through real business doors:
 *
 *   real deposit creation      → representation class + current pointer written
 *   real sale completion       → the ROOT is consumed by that exact sale
 *   real cancellation/reversal → the source row becomes live again
 *   here                       → successor claim + OPEN root + moved pointer
 *                                + a truthful vehicle projection
 *
 * ## What commits, and what does not
 *
 * ⚠️ THIS PARAGRAPH HAS BEEN WRONG TWICE, IN OPPOSITE DIRECTIONS. Read it as a
 * statement about the CALLER's transaction, never as a safety guarantee of its
 * own — nothing tests prose, which is exactly how it went stale both times.
 *
 * Round one it claimed "all of it, or none of it" when the deferred seam ran
 * inside `drainEntries`' per-row `try`/`catch`, so a throw committed every
 * write already made. I rewrote it for that. Round three my OWN structural
 * split falsified the correction: the rewrite still says a throw un-does
 * nothing at the deferred seam, and that stopped being true the moment
 * settlement moved into its own registered mutation.
 *
 * What is true at each of the two call sites, as of SCRUM-208 c15825:
 *
 *  - **Deferred** — `accountingOutbox.performAuthoritySettlement` (Tx C) is a
 *    registered mutation with nothing catching inside it. A throw aborts THAT
 *    transaction: no successor root, no claim, no moved pointer, no re-held
 *    source, no vehicle projection. The accounting reversal committed in an
 *    earlier transaction and is untouched. The observer sees the failed
 *    execution and the work retries under a bounded budget.
 *  - **Synchronous** — `saleCancellation.reinstateAppliedDeposits` runs inside
 *    the cancellation mutation with no enclosing catch, so a throw aborts the
 *    whole cancellation. Also a real rollback boundary.
 *
 * ⚠️ THAT IS NOT A LICENCE TO WRITE FIRST AND THROW LATER. Pre-flighting every
 * throwing read stays the design, for a reason a rollback does not address: a
 * KNOWN contradiction is an expected terminal business answer, and routing it
 * through a throw spends the technical retry budget and finally reports "could
 * not be settled after repeated attempts" — a sentence that names nothing the
 * repairer can act on. Rollback protects the DATA; the pre-flight protects the
 * AUDIT RECORD. Both are required, and `probeCanonicalHold` is now shared by
 * the DIRECT and SLICE paths so neither can classify a contradiction late.
 *
 * `restoreCommitment`'s postcondition RAISES, because both boundaries above
 * are real — see the note on `RestorationOutcome`. A post-write invariant
 * failure is never a returned value.
 *
 * The old contract — an authority result is not an accounting failure — is
 * preserved for every BUSINESS answer: a legacy org, a rival, ambiguity,
 * nothing to restore and a refused binding are all typed values, never thrown.
 */
export async function restoreAuthorityAfterReversal(
  ctx: MutationCtx,
  args: {
    /** ONE clock reading and ONE actor for the whole run. */
    run: AuthorityRunContext;
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    /** The exact source row — a sliced deposit names its hold row. */
    source: SourceRef;
    /** The exact sale whose cancellation is being applied. */
    saleId: Id<"sales">;
    /** Who the restored episode is recorded as having been opened by. */
    createdBy: Id<"users">;
    /**
     * Make the source row live again — the deferred half of a cancellation
     * that deliberately left the hold down while the reversing journal was
     * only queued.
     *
     * ⚠️ RUN BETWEEN THE DECISION AND THE EXECUTION, NEVER BEFORE THE
     * DECISION. The deferred caller used to reinstate the hold first and take
     * its OWN `resolveOwnership` reading to decide whether a rival held the
     * car. That second opinion cannot tell a rival's root from THIS deal's own
     * restored one — so on a deal paid in two instalments, the first
     * instalment restored the deal and the second was then reported as a rival
     * OF ITS OWN CUSTOMER'S root, leaving that money held with no hold and no
     * episode. The resolver already answers this question, and it answers it
     * correctly: JOIN_LINEAGE.
     *
     * Omitted by the synchronous caller, whose money-side reopening has to
     * happen whatever the authority decides.
     */
    makeSourceLive?: (ctx: MutationCtx) => Promise<void>;
  }
): Promise<DeferredAuthorityOutcome> {
  const context = await tryDecisionContext(ctx, args.run, args.orgId);
  if (context.kind === "WITHHELD") {
    return { outcome: "AUTHORITY_WITHHELD_CANONICAL_UNAVAILABLE", detail: context.reason };
  }
  const { decision } = context;
  if (decision.authorityVersion !== "V1") {
    // ⚠️ RETURNED, NEVER THROWN, AND NEVER FALLEN BACK FROM. Most
    // organizations are legacy today. Throwing would abort a cancellation
    // whose accounting is already correct; falling back to the legacy readers
    // would answer a canonical question with data the canonical model has not
    // been established over, and record it as canonical.
    return {
      outcome: "AUTHORITY_WITHHELD_CANONICAL_UNAVAILABLE",
      detail: "this dealership is not on the canonical commitment authority",
    };
  }

  // ⚠️ CHECKED BEFORE ANY WRITE, so the projection postcondition below cannot
  // be unsatisfiable. `syncVehicleHoldStatus` deliberately declines to touch a
  // SOLD or ARCHIVED car, so restoring a commitment onto one would leave a
  // projection that can never be made truthful and an outbox entry that
  // retries forever. A car sold to somebody else is a business answer.
  const vehicle = await ctx.db.get(args.vehicleId);
  if (!vehicle || vehicle.isDeleted === true || vehicle.orgId !== args.orgId) {
    return {
      outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS",
      detail: "that vehicle record is no longer available in this dealership",
    };
  }
  if (vehicle.status === "SOLD" || vehicle.status === "ARCHIVED") {
    return {
      outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS",
      detail: `the vehicle is ${vehicle.status}`,
    };
  }

  // ⚠️ PRE-FLIGHT — EVERY THROWING READ, BEFORE THE FIRST WRITE.
  //
  // `hasCanonicalDepositHold` REFUSES rather than filters when a row
  // contradicts the range it was found in — a `holdActive: true` deposit that
  // is VOIDED or deleted — and refusing means throwing. Reaching that after
  // the successor root and claim are written is precisely the half-restoration
  // this design must not commit, and a throw does not undo it. So the reader
  // is exercised HERE, where catching costs nothing because nothing has been
  // written yet, and a contradiction becomes a durable outcome instead.
  const probe = await probeCanonicalHold(ctx, decision, args.vehicleId);
  if (!probe.ok) {
    return { outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_INCONSISTENT", detail: probe.reason };
  }

  // ⚠️ SCRUM-712 F1: the pending-share gate is evaluated HERE, before anything is
  // written. `restoreCommitment` repeats it, but by then `makeSourceLive` has
  // already made the deposit live, and a refusal at that point returned a
  // false-lawful outcome with the write committed.
  if (
    await pendingBlocksRestoration(ctx, args.orgId, args.vehicleId, {
      kind: "SALE_CANCELLED",
      saleId: args.saleId,
    })
  ) {
    return {
      outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS",
      detail: COMMITMENT_MESSAGES.pendingDepositDisposition,
    };
  }

  // ⚠️ DECIDE BEFORE MAKING THE SOURCE LIVE, AND LET THE RESOLVER OWN THE
  // JUDGMENT. It writes nothing, and it is the only thing that can tell a
  // rival's root apart from a later generation of this deal's own lineage.
  const decided = await resolveRestorationDecision(ctx, {
    decision,
    source: args.source,
    vehicleId: args.vehicleId,
    intent: { kind: "SALE_CANCELLED", saleId: args.saleId },
  });
  switch (decided.decision) {
    case "RIVAL":
      return { outcome: "ACCOUNTING_REVERSED_NO_AUTHORITY_RIVAL", rootId: decided.rivalRootId };
    case "AMBIGUOUS":
      return {
        outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_AMBIGUOUS",
        detail: `${decided.openRootCount} open commitment roots on this vehicle`,
      };
    case "REFUSE":
      return { outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS", detail: decided.reason };
    case "ALREADY_LIVE":
    case "JOIN_LINEAGE":
    case "OPEN_SUCCESSOR":
      break;
  }

  // The decision says this deal comes back. NOW the money may hold its car
  // again — inside the same transaction as the episode that justifies it.
  if (decided.decision !== "ALREADY_LIVE" && args.makeSourceLive) {
    await args.makeSourceLive(ctx);

    // ⚠️ AND THE REFUSAL IS READ. A GUARD NOBODY READS IS NOT A GUARD.
    //
    // `makeSourceLive` returns `void`, so a writer that declined — a deleted
    // row, a sliced representation, another dealership's deposit — used to be
    // indistinguishable from one that succeeded. Execution carried on and
    // `restoreCommitment` opened a successor root, attached a claim and moved
    // the source pointer for a source that is not live; the postcondition
    // reported INCONSISTENT only AFTER all three writes were committed. Found
    // by Codex against 641ead8cb, in the fix that closed the round before it.
    //
    // ⚠️ THIS CANNOT BE HOISTED INTO THE RESOLVER. At decision time the source
    // is legitimately NOT live: a deferred cancellation deliberately leaves the
    // hold down while the reversal sits in the outbox, and `makeSourceLive` is
    // the step that changes that. Liveness is only a meaningful question once
    // the callback has run, so the check belongs here and nowhere earlier.
    //
    // The binding is re-read rather than a boolean returned from the writer,
    // because a boolean would only carry that one writer's opinion. This reads
    // the same state `restoreCommitment` is about to depend on — pointer,
    // evidence, lineage and liveness together — while nothing has been written.
    //
    // ⚠️ AND IT CANNOT THROW HERE, WHICH IS WHY IT IS SAFE TO CALL AFTER A
    // WRITE. `resolveCanonicalBinding` returns `{ok:false}` for every
    // structural refusal, and its one throwing path —
    // `requireCanonicalAuthority` — fires only when
    // `decision.authorityVersion !== "V1"`. That was already proven above: the
    // function returned AUTHORITY_WITHHELD_CANONICAL_UNAVAILABLE for a
    // non-canonical org before the first write, `decision` is a `const` and is
    // never reassigned, and `makeSourceLive` touches only `deposits`. The
    // invariant is real but implicit, so it is written down here rather than
    // left for the next reader to re-derive under time pressure. Raised by
    // Sonnet MAX against e3850d972.
    const relive = await resolveCanonicalBinding(ctx, decision, {
      source: args.source,
      vehicleId: args.vehicleId,
    });
    if (!relive.ok || !relive.binding.live) {
      return {
        outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_INCONSISTENT",
        detail: relive.ok
          ? "this source could not be made live again, so nothing was restored"
          : relive.reason,
      };
    }
  }

  const restored =
    decided.decision === "ALREADY_LIVE"
      ? ({
          decision: "RESTORED" as const,
          rootId: decided.rootId,
          claimId: decided.claimId,
          opened: "JOINED" as const,
        })
      : await restoreCommitment(ctx, {
          decision,
          source: args.source,
          vehicleId: args.vehicleId,
          intent: { kind: "SALE_CANCELLED", saleId: args.saleId },
          createdBy: args.createdBy,
        });

  // ⚠️ RE-RESOLVED, NOT ASSUMED. The decision above wrote nothing, so the
  // execution re-derives it from state that `makeSourceLive` may have changed.
  // These branches are therefore reachable even though the pre-check passed,
  // and each is reported rather than raised.
  switch (restored.decision) {
    case "RIVAL":
      return { outcome: "ACCOUNTING_REVERSED_NO_AUTHORITY_RIVAL", rootId: restored.rivalRootId };
    case "AMBIGUOUS":
      return {
        outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_AMBIGUOUS",
        detail: `${restored.openRootCount} open commitment roots on this vehicle`,
      };
    case "REFUSE":
      return { outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS", detail: restored.reason };
    // ⚠️ THERE IS NO `INCONSISTENT` CASE, AND THERE CANNOT BE ONE. A post-write
    // invariant failure now throws out of `restoreCommitment` and rolls this
    // whole mutation back, so there is no value left here to translate into an
    // outcome. Re-adding a case would not compile: the variant is gone from
    // `RestorationOutcome` (SCRUM-208 c16000).
    case "ALREADY_LIVE":
    case "RESTORED":
      break;
  }

  // ⚠️ THE PROJECTION IS PART OF THE SAME OUTCOME, AND IT IS COMPUTED FROM THE
  // CANONICAL RANGES. Left to its own readers `syncVehicleHoldStatus` would
  // consult `getActiveDepositHolds`, whose capped post-filtered read can answer
  // "nothing holds this car" moments after the authority proved somebody does —
  // leaving the restored car advertised as available.
  const after = await probeCanonicalHold(ctx, decision, args.vehicleId);
  if (!after.ok) {
    return { outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_INCONSISTENT", detail: after.reason };
  }
  if (!after.held) {
    return {
      outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_INCONSISTENT",
      detail: "the deal was restored but no hold record shows this vehicle held",
    };
  }
  await syncVehicleHoldStatus(ctx, args.vehicleId, args.createdBy, { hasHold: true });

  const projected = await ctx.db.get(args.vehicleId);
  // Re-READ, not assumed from the call above. `resolveHoldTargetStatus` is the
  // one definition of what a held car's status should be, so asking it to name
  // a remaining change is exactly the assertion "nothing is left to do".
  const remaining = projected ? resolveHoldTargetStatus(projected, true) : null;
  if (!projected || (remaining !== null && remaining !== projected.status)) {
    return {
      outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_INCONSISTENT",
      detail: "the vehicle's advertised status could not be brought in line with its restored deal",
    };
  }

  return { outcome: "RESTORED", rootId: restored.rootId, claimId: restored.claimId };
}
