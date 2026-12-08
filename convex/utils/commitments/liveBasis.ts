/**
 * SCRUM-1120 — live-basis probes and the vehicle-committed refusals, moved verbatim
 * from `convex/commitments.ts`.
 */

import { ConvexError } from "convex/values";
import { hasActiveDepositHold, hasActiveDepositHoldExact } from "../depositHelpers";
import {
  AuthorityDecisionContext,
  hasCanonicalDepositHold,
  hasCanonicalReservationHold,
} from "../commitmentKernel";
import { IN_FLIGHT_FINANCE_STATUSES as FINANCE_IN_FLIGHT } from "../financeStatuses";
import { hasPendingDisposition } from "../depositCancellationPending";
import { Doc, Id } from "../../_generated/dataModel";
import { MutationCtx } from "../../_generated/server";
import { reservationIsLive, resolveOwnership } from "./ownership";
import type { CommitmentLineage } from "./ownership";
import { COMMITMENT_MESSAGES } from "./messages";
import { assertAcquirable } from "./actingRoot";

/**
 * IS ANY INDEPENDENT BASIS STILL HOLDING THIS CAR?
 *
 * The owner's rule (c15683): releasing one piece of evidence removes THAT
 * evidence and nothing else. The root stays OPEN while another independent live
 * basis legitimately holds the vehicle, so the money operation can succeed
 * without pretending the deal ended.
 *
 * ⚠️ DO NOT REPLACE THIS WITH `syncVehicleHoldStatus`'s `hasHold`. That
 * function answers a DIFFERENT question — "should the vehicle row read
 * RESERVED" — and FINANCE IS NOT IN IT. Reusing it would release a root while
 * an APPROVED application still held the car.
 *
 * ⚠️ AND IT IS NOT READ OFF THE CLAIMS. Under B+ claims stay ACTIVE forever,
 * including on a CONSUMED root, so `claim.status === "ACTIVE"` is not evidence
 * that anything still holds the car. Every basis below is read from the source
 * record that actually confers the hold.
 */
export async function hasLiveCommitmentBasis(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    /** The ONE clock reading for this decision. See `resolveActingRoot`. */
    decisionNow: number;
    /**
     * Kinds to treat as already gone.
     *
     * For an operation that is ITSELF about to end a basis and needs to know
     * whether anything ELSE holds the car — `deposits.releaseVehicleAllocation`
     * asking "may I take this car out of the deal?" while its own deposit
     * obviously still holds it. Without this the answer is always yes and the
     * guard never fires.
     */
    excludeKinds?: ReadonlyArray<"DEPOSIT" | "RESERVATION" | "FINANCE">;
    /**
     * SCRUM-208 c15808 — READ THE CANONICAL RANGES INSTEAD OF THE LEGACY ONES.
     *
     * ⚠️ A CANONICAL AUTHORITY WRITE MAY NOT REST ON THE DEFECTIVE READER.
     * `hasActiveDepositHold` delegates to `getActiveDepositHolds`, which
     * `.take(50)`s an index range and post-filters it — so fifty stale
     * `holdActive: true` rows on one car hide a live hold behind them. That
     * false negative is reproduced directly in `commitmentCutover.test.ts`
     * against this very reader. Reaching it from `releaseRootIfNoLiveBasis`
     * means an authority that answers "nothing holds this car" and RELEASES a
     * root while a rival's paid deposit is live underneath.
     *
     * When a canonical decision is supplied every deposit and reservation
     * basis is read through the exact ranges, where every row in range is by
     * construction live. Absent, the legacy readers stand unchanged — a legacy
     * org has no canonical ranges to read and must keep working exactly as it
     * did.
     */
    decision?: AuthorityDecisionContext;
    /** Require exact deposit liveness when this legacy caller may release the car. */
    exactDepositReader?: boolean;
  }
): Promise<boolean> {
  const skip = (kind: "DEPOSIT" | "RESERVATION" | "FINANCE") =>
    args.excludeKinds !== undefined && args.excludeKinds.includes(kind);

  // ⚠️ SCRUM-712: AN INDEPENDENT BLOCK, evaluated before and regardless of
  // `excludeKinds`. A caller that excludes the DEPOSIT kind to ask "does
  // anything ELSE hold this car?" must still be told that an undecided
  // cancelled-sale share does.
  if (await hasPendingDisposition(ctx, args.orgId, args.vehicleId)) return true;

  // ⚠️ ONE CLOCK, OR NONE. A decision carrying a different instant from the one
  // this call was told to judge against would silently answer a second
  // question. That is a programming fault, not a business condition.
  const canonical =
    args.decision !== undefined && args.decision.authorityVersion === "V1"
      ? args.decision
      : undefined;
  if (canonical && canonical.now !== args.decisionNow) {
    throw new Error(
      `hasLiveCommitmentBasis: decision clock ${canonical.now} disagrees with decisionNow ${args.decisionNow}`
    );
  }

  // DEPOSIT — the product's own definition of a deposit hold, not a second
  // opinion about it. On a multi-vehicle quote a row holds a car only while
  // that car's own share is live, which `getActiveDepositHolds` already knows.
  if (!skip("DEPOSIT")) {
    const held = canonical
      ? await hasCanonicalDepositHold(ctx, canonical, args.vehicleId)
      : args.exactDepositReader
        ? await hasActiveDepositHoldExact(ctx, args.vehicleId, { orgId: args.orgId })
        : await hasActiveDepositHold(ctx, args.vehicleId);
    if (held) return true;
  }

  // RESERVATION — the certified predicate, with the decision's own clock. An
  // ACTIVE row past its expiry is NOT live, merely unswept: the sweep's own
  // query is the spec, and `.take(100)` means a backlog can stretch that window
  // well past the cron.
  if (!skip("RESERVATION")) {
    if (canonical) {
      if (await hasCanonicalReservationHold(ctx, canonical, args.vehicleId)) return true;
    } else {
      for await (const reservation of ctx.db
        .query("vehicleReservations")
        .withIndex("by_org_vehicle_status", (q) =>
          q.eq("orgId", args.orgId).eq("vehicleId", args.vehicleId).eq("status", "ACTIVE")
        )) {
        if (reservationIsLive(reservation, args.decisionNow)) return true;
      }
    }
  }

  // FINANCE — an application still able to progress toward finalization.
  if (!skip("FINANCE")) {
    for await (const application of ctx.db
      .query("financeApplications")
      .withIndex("by_vehicle", (q) => q.eq("vehicleId", args.vehicleId))) {
      if (application.orgId !== args.orgId) continue;
      if (FINANCE_IN_FLIGHT.includes(application.status)) return true;
    }
  }

  return false;
}

/** Read the tenant's one OPEN root. Return null for a free car and refuse ambiguous ownership. */
export async function openRootForFinalization(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  vehicleId: Id<"vehicles">
): Promise<Doc<"commitmentRoots"> | null> {
  const ownership = await resolveOwnership(ctx, orgId, vehicleId);
  if (ownership.kind === "FREE") return null;
  if (ownership.kind === "AMBIGUOUS") {
    throw new ConvexError(COMMITMENT_MESSAGES.ambiguousOwnership);
  }
  const root = ownership.root;
  // Recheck the tenant and vehicle before granting terminal write authority.
  if (root.orgId !== orgId || String(root.vehicleId) !== String(vehicleId)) {
    throw new ConvexError(COMMITMENT_MESSAGES.ambiguousOwnership);
  }
  return root;
}

/**
 * Ask the canonical ranges whether anything holds this car, WITHOUT letting a
 * contradiction escape as a throw.
 *
 * ⚠️ THIS CATCH IS SAFE ONLY BECAUSE OF WHERE IT IS CALLED. Catching after a
 * write would commit a half-restoration and report it as a clean business
 * outcome, which is the whole defect this round exists to close. Every call
 * site is either before any write, or after the writes are already
 * unrecoverable and the only remaining question is what to record.
 *
 * ⚠️ EXPORTED BECAUSE BOTH SOURCE REPRESENTATIONS NEED IT, AND ONLY ONE HAD IT
 * (SCRUM-208 c15825). The DIRECT path reached this through
 * `restoreAuthorityAfterReversal`; the SLICE path went straight to
 * `settleAuthorityAfterReversal` with no pre-flight at all. So a known
 * canonical contradiction on a slice THREW, rolled its settlement back, spent
 * a technical retry, and after the budget ran out surfaced as a generic "could
 * not be settled after repeated attempts" — the one sentence that tells the
 * repairer nothing. A contradiction is an EXPECTED terminal answer for both
 * representations and must never enter the technical retry channel.
 */
export async function probeCanonicalHold(
  ctx: MutationCtx,
  decision: AuthorityDecisionContext,
  vehicleId: Id<"vehicles">
): Promise<{ ok: true; held: boolean } | { ok: false; reason: string }> {
  try {
    const held =
      (await hasCanonicalDepositHold(ctx, decision, vehicleId)) ||
      (await hasCanonicalReservationHold(ctx, decision, vehicleId));
    return { ok: true, held };
  } catch (error) {
    // A ConvexError from `refuseContradiction` is curated: it is written for
    // the person who has to repair the records, and it names only their own
    // data. That one is safe to persist and is the whole value of the outcome.
    if (error instanceof ConvexError) {
      return { ok: false, reason: String(error.data ?? error.message) };
    }
    // ⚠️ ANYTHING ELSE IS LOGGED, NEVER PERSISTED. This reason becomes
    // `authorityOutcomeDetail`, and `accountingOutbox.listPending` returns the
    // whole row to any tenant user holding VIEW_FINANCE — so recording a raw
    // technical message here would put backend internals in front of a
    // dealership. An unexpected error is also not a diagnosis: "records
    // disagree" is what the operator can act on, and the engineer gets the
    // real error from the server log.
    console.error("[canonical-hold-probe] unexpected failure", { vehicleId, error });
    return {
      ok: false,
      reason: "this vehicle's hold records could not be read, so a person must review them",
    };
  }
}

/** Require operators to end the holding workflow before removing its vehicle. */
export async function assertNoLiveBasisHolds(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    decisionNow: number;
    message: string;
    /**
     * The basis this operation is itself ending. Excluded so the question is
     * "does anything ELSE hold this car", which is the one being asked.
     */
    excludeKinds?: ReadonlyArray<"DEPOSIT" | "RESERVATION" | "FINANCE">;
  }
): Promise<void> {
  const root = await openRootForFinalization(ctx, args.orgId, args.vehicleId);
  if (!root) return;
  if (
    await hasLiveCommitmentBasis(ctx, {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      decisionNow: args.decisionNow,
      excludeKinds: args.excludeKinds,
    })
  ) {
    throw new ConvexError(args.message);
  }
}

/** Require every open commitment to end before removing a vehicle from inventory. */
export async function assertVehicleNotCommitted(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    message: string;
  }
): Promise<void> {
  const root = await openRootForFinalization(ctx, args.orgId, args.vehicleId);
  if (root) throw new ConvexError(args.message);
}

/** Check ownership at sale completion. A stale approval can survive cancellation and reacquisition. A free car permits a walk-in sale. */
export async function assertSaleMayCompleteForVehicle(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    lineage: CommitmentLineage;
    actingCustomerId?: Id<"customers"> | null;
    /** A car document the caller already loaded: the liveness check then reads nothing. */
    vehicle?: Doc<"vehicles">;
  }
): Promise<void> {
  await assertAcquirable(ctx, {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    lineage: args.lineage,
    actingCustomerId: args.actingCustomerId,
    vehicle: args.vehicle,
    message: COMMITMENT_MESSAGES.heldByAnotherDealSale,
  });
}
