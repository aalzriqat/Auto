/**
 * SCRUM-1120 — refusal messages of the vehicle commitment authority, moved verbatim
 * from `convex/commitments.ts`.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Refusal messages. Deliberately in the dealership's language: whoever hits one
// is standing in front of a customer, not reading a stack trace.
// ─────────────────────────────────────────────────────────────────────────────

export const COMMITMENT_MESSAGES = {
  /**
   * SCRUM-712 — a cancelled sale's deposit share on this car has no refund or
   * forfeit recorded yet. Applies to EVERY customer, including the one whose
   * deposit it is (Sol 6 ruling c22231, option A).
   */
  pendingDepositDisposition:
    "A deposit from a cancelled sale on this vehicle still needs a refund or forfeiture decision. Complete that decision before the vehicle can be committed, sold or made available again.",
  heldByAnotherDeal:
    "This vehicle is already committed to another deal. Release that commitment before starting a new one.",
  heldByAnotherDealSale:
    "This vehicle is already committed to another deal and cannot be sold on this one. Release the existing commitment first, or complete the sale on the deal that holds it.",
  heldByAnotherDealTradeIn:
    "That trade-in vehicle is already committed to another deal and cannot be taken in on this one.",
  /**
   * Two OPEN roots on one physical car is corrupt state, not a tie to be
   * broken. Refusing loudly is the only safe answer: picking one would hand the
   * car to whichever deal happened to sort first.
   */
  ambiguousOwnership:
    "This vehicle has conflicting commitment records and cannot be acted on until they are resolved. Please contact support.",
  /**
   * A supplied lineage field that does not stand up: a quote, reservation or
   * deposit that is not real, not this dealership's, not this customer's, or
   * simply not about this car. Naming one is an affirmative claim, so a false
   * one refuses rather than being ignored.
   */
  unprovableLineage:
    "The quote, reservation or deposit given for this vehicle does not apply to it, so the vehicle cannot be committed to that deal.",
  /**
   * A deposit's vehicle hold that cannot say which episode it came from. Under
   * the canonical model every hold is written alongside the acquisition that
   * created it and carries that episode's id; one that does not is either state
   * from before the model existed (SCRUM-201) or a row written incompletely.
   * Neither may be guessed at.
   */
  unprovenProvenance:
    "This vehicle's share of the deposit is missing its commitment record and cannot be re-applied until it is restored. Please contact support.",
  /**
   * M3. A sale offered as the provenance for closing a deal that is not this
   * dealership's, or is not about this car. The root's `consumedBySaleId` is the
   * entry point Phase 3 uses to get from a cancelled sale back to its deal, so a
   * stamp naming the wrong sale is worse than no stamp at all — it would send a
   * later reversal at somebody else's deal with full confidence.
   */
  saleProvenanceMismatch:
    "This sale does not belong to this vehicle's dealership record and cannot be recorded as the sale that closed its deal. Please contact support.",
  /**
   * M3. An operation whose meaning is "take this car out of the deal" —
   * removing a vehicle's allocation, or deleting it from inventory — while
   * another independent basis still legitimately holds it. Ending that other
   * workflow is a decision for an operator, not a side effect of this one.
   */
  vehicleStillHeldByAnotherBasis:
    "This vehicle is still held by another part of this deal. End that first — release the reservation, or reject or cancel the finance application — then remove the vehicle.",
} as const;
