/**
 * SCRUM-1120 — reading who holds a vehicle, plus the lineage and acting-root types,
 * moved verbatim from `convex/commitments.ts`.
 */

import { Doc, Id } from "../../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../../_generated/server";

// ─────────────────────────────────────────────────────────────────────────────
// Ownership — reading the authority.
// ─────────────────────────────────────────────────────────────────────────────

export type Ownership =
  | { kind: "FREE" }
  | { kind: "OWNED"; root: Doc<"commitmentRoots"> }
  | { kind: "AMBIGUOUS"; roots: Doc<"commitmentRoots">[] };

/**
 * Who holds this car right now.
 *
 * ⚠️ I10 — a claim pointing at a non-OPEN root is stale bookkeeping, not
 * ownership, so ownership is read from the ROOT and not from claim rows. A
 * fixed page must never decide freeness either: a car with more historical
 * roots than a page limit would read as free.
 */
export async function resolveOwnership(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  vehicleId: Id<"vehicles">
): Promise<Ownership> {
  const open: Doc<"commitmentRoots">[] = [];
  for await (const root of ctx.db
    .query("commitmentRoots")
    .withIndex("by_org_vehicle_status", (q) =>
      q.eq("orgId", orgId).eq("vehicleId", vehicleId).eq("status", "OPEN")
    )) {
    open.push(root);
    // Two is already corrupt; a third tells us nothing more and streaming the
    // rest of a corrupt set buys nothing.
    if (open.length > 1) break;
  }
  if (open.length === 0) return { kind: "FREE" };
  if (open.length === 1) return { kind: "OWNED", root: open[0] };
  return { kind: "AMBIGUOUS", roots: open };
}

// ─────────────────────────────────────────────────────────────────────────────
// M1 — the single root decision.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How an operation proves which deal it belongs to.
 *
 * `quoteId` is PROOF, not identity (I3): presenting a quote says "I am acting
 * for the deal this quote belongs to". `reservationId` does the same for a deal
 * that began life as a reservation, before any quote exists.
 */
export type CommitmentLineage = {
  /** "I am acting for the deal this quote belongs to." */
  quoteId?: Id<"quotes"> | null;
  /** "I am acting for the deal this reservation IS." */
  reservationId?: Id<"vehicleReservations"> | null;
  /**
   * "I am acting for the deal this deposit belongs to."
   *
   * The proof a door presents when it has money on the deal but no quote to
   * show — reserving a car the same deal's deposit already holds, for one.
   */
  depositId?: Id<"deposits"> | null;
  /**
   * "This operation converts that reservation's deal into mine."
   *
   * ⚠️ EXPLICIT, AND THE ONLY WAY A RESERVATION-ORIGIN DEAL CONTINUES. The
   * caller names the exact reservation; the authority checks it is the one the
   * holding root actually came from. Matching on customer + vehicle instead
   * would be the inference I2 forbids by name — the same customer opening a
   * second deal on the same car is a DIFFERENT deal, and no amount of
   * coincidence makes it a continuation.
   */
  adoptReservationId?: Id<"vehicleReservations"> | null;
};

export type ActingRoot =
  | { decision: "JOIN"; rootId: Id<"commitmentRoots"> }
  /** A reservation's deal, formally continued under a quote. */
  | {
      decision: "ADOPT_RESERVATION";
      rootId: Id<"commitmentRoots">;
      reservationId: Id<"vehicleReservations">;
    }
  | { decision: "OPEN_NEW" }
  | { decision: "REFUSE"; message: string };

/**
 * ⚠️ A RESERVATION'S STORED STATUS IS A CACHE OF ITS LIFETIME, NOT THE LIFETIME.
 *
 * `expiresAt` is when the reservation actually stops holding the car.
 * `status` only catches up when the 15-minute `expire-vehicle-reservations`
 * cron next runs, so an expired reservation reads `ACTIVE` for a window — and
 * longer than the interval suggests, because that sweep takes at most 100 rows
 * per pass and a backlog carries over.
 *
 * The authority used to test the enum alone, which made it the ONE place that
 * believed a stale cache. Its neighbours never did: the duplicate-reservation
 * guard in `vehicles.createReservation` admits only
 * `expiresAt === undefined || expiresAt > now`, and the sweep's own query is
 * `status === "ACTIVE" AND expiresAt <= now` — a written admission that ACTIVE
 * rows can be expired. So an expired reservation was adoptable, and re-headed a
 * live commitment root onto a new quote.
 *
 * ⚠️ THE BOUNDARY IS DELIBERATE AND IS `>`, NOT `>=`. A reservation whose
 * expiry is exactly the decision instant has expired: at that moment the sweep
 * would already select it. Ties go to refusal, like every other rule here.
 *
 * A row with NO `expiresAt` stays live while ACTIVE, matching the neighbouring
 * guard exactly. That is deliberate compatibility with rows written before
 * expiry was mandatory, not an invented migration.
 *
 * ⚠️ IT ANSWERS, IT DOES NOT CLEAN UP. Nothing here patches `status` or
 * releases anything: the authority decides whether a proof is live, and the
 * existing sweeper owns materialising that into the row. Mutating lifecycle
 * inside a decision a query context may also call would race the cron that
 * owns it.
 */
export function reservationIsLive(
  reservation: Doc<"vehicleReservations">,
  decisionNow: number
): boolean {
  if (reservation.status !== "ACTIVE") return false;
  return reservation.expiresAt === undefined || reservation.expiresAt > decisionNow;
}
