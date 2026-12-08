/**
 * SCRUM-1120 — the tagged commitment evidence union and its readers, moved verbatim
 * from `convex/commitments.ts`.
 */

import { ConvexError } from "convex/values";
import { Doc, Id } from "../../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../../_generated/server";
import { COMMITMENT_MESSAGES } from "./messages";

// ─────────────────────────────────────────────────────────────────────────────
// M2 — evidence is a tagged union.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ⚠️ The tag is the DEFINING reference, not "whichever id happens to be set".
 *
 * A reservation legitimately carries the deposit taken alongside it, so a row
 * can hold two references. Reading the evidence as
 * `depositId ?? applicationId ?? reservationId` reported that deposit as a
 * reservation's evidence and let the reservation reference drift unnoticed.
 */
export type CommitmentEvidence =
  | { kind: "DEPOSIT"; depositId: Id<"deposits"> }
  | { kind: "FINANCE"; applicationId: Id<"financeApplications"> }
  | {
      kind: "RESERVATION";
      reservationId: Id<"vehicleReservations">;
      /** Context, never the defining reference. */
      depositId?: Id<"deposits">;
    };

/** The evidence a stored episode was opened on, reconstructed from its tag. */
export function evidenceOf(claim: Doc<"vehicleCommitmentClaims">): CommitmentEvidence {
  switch (claim.evidenceKind) {
    case "DEPOSIT":
      if (!claim.depositId) throw new Error(`claim ${claim._id} is DEPOSIT with no depositId`);
      return { kind: "DEPOSIT", depositId: claim.depositId };
    case "FINANCE":
      if (!claim.applicationId)
        throw new Error(`claim ${claim._id} is FINANCE with no applicationId`);
      return { kind: "FINANCE", applicationId: claim.applicationId };
    case "RESERVATION":
      if (!claim.reservationId)
        throw new Error(`claim ${claim._id} is RESERVATION with no reservationId`);
      return {
        kind: "RESERVATION",
        reservationId: claim.reservationId,
        ...(claim.depositId ? { depositId: claim.depositId } : {}),
      };
  }
}

/** The reference that DEFINES an evidence value, for identity comparisons. */
export function evidenceRef(evidence: CommitmentEvidence): string {
  switch (evidence.kind) {
    case "DEPOSIT":
      return String(evidence.depositId);
    case "FINANCE":
      return String(evidence.applicationId);
    case "RESERVATION":
      return String(evidence.reservationId);
  }
}

/**
 * The evidence a released deposit slice should be re-acquired under.
 *
 * CARRIED FROM THE SOURCE EPISODE, NOT ASSUMED FROM THE ROW AND NOT REDISCOVERED
 * FROM HISTORY. A deposit taken with a reservation is RESERVATION evidence that
 * happens to have a deposit attached. Re-acquiring it as `{ kind: "DEPOSIT" }`
 * because the surrounding row is a `depositVehicleHolds` is precisely the
 * inference this replacement removes: it is what turned a consumed reservation
 * episode into a live DEPOSIT-kind claim on a second root.
 *
 * ## Why a pointer, and not a search
 *
 * The first correction of this function asked the right question — which
 * episode does THIS car's slice of THIS money come from — but answered it by
 * reading every episode sharing that deposit and that vehicle and checking they
 * agreed. Agreement is the NORMAL case, so the read grew with the deal's
 * history: a reproduction of ordinary reacquisition read 61 rows to return one
 * answer, and an authority that eventually meets Convex's transaction limit is
 * not a complete authority. Bounding it with a page size would have been worse
 * still, reintroducing the truncated-read correctness boundary SCRUM-195 exists
 * to remove.
 *
 * So the hold carries the exact claim it was created alongside (M2's own rule:
 * evidence is tagged and carried, never rediscovered), and this is one `get`.
 * A pointer rather than copied evidence columns, so there is no second,
 * independently mutable copy of the truth to drift.
 *
 * ⚠️ AND IT FAILS CLOSED. Every Phase-1 writer stamps the pointer, so a hold
 * without one is either state from before the canonical model (SCRUM-201 owns
 * the cutover) or a row written incompletely — never an ordinary deposit-only
 * hold to be waved through. The permissive "no claim anywhere, therefore
 * DEPOSIT" default this function used to end on is gone: it existed to cover a
 * shape the model no longer produces, and certifying it with a test would have
 * pinned an assumption instead of removing it.
 */
export async function evidenceForDepositHold(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  hold: Doc<"depositVehicleHolds">
): Promise<CommitmentEvidence> {
  if (!hold.sourceCommitmentClaimId) {
    throw new ConvexError(COMMITMENT_MESSAGES.unprovenProvenance);
  }
  const claim = await ctx.db.get(hold.sourceCommitmentClaimId);
  // The pointer is checked against the row it is stored on rather than trusted.
  // A dangling id, another dealership's episode, or one belonging to a
  // different car or a different deposit all mean the same thing: this hold
  // cannot prove where it came from.
  if (!claim || claim.orgId !== orgId) {
    throw new ConvexError(COMMITMENT_MESSAGES.unprovenProvenance);
  }
  if (String(claim.vehicleId) !== String(hold.vehicleId)) {
    throw new ConvexError(COMMITMENT_MESSAGES.unprovenProvenance);
  }
  if (!claim.depositId || String(claim.depositId) !== String(hold.depositId)) {
    throw new ConvexError(COMMITMENT_MESSAGES.unprovenProvenance);
  }
  return evidenceOf(claim);
}
