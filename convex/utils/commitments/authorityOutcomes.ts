/**
 * SCRUM-1120 — deferred authority outcomes and their severity order, moved verbatim
 * from `convex/commitments.ts`.
 */

import { Id } from "../../_generated/dataModel";

/**
 * OPEN -> RELEASED, but ONLY when nothing else still holds the car.
 *
 * Call this at the END of a door's handler, after that door's own writes have
 * ended its own basis. Evaluated any earlier it would read a basis the same
 * mutation is about to retire and leave the root open forever — which is the
 * compound case `releaseHoldForApplicationQuote` produces, ending a FINANCE and
 * a RESERVATION basis in one call.
 *
 * A release is not a sale: `consumedBySaleId` is never written here.
 */
/**
 * SCRUM-208 — WHAT THE VEHICLE AUTHORITY DID AFTER A REVERSAL POSTED.
 *
 * ⚠️ ONCE THE JOURNAL EXISTS, AN AUTHORITY OUTCOME IS NOT AN ACCOUNTING
 * FAILURE. The money has already moved back. A fail-closed throw at this point
 * lands in the outbox drain's generic `catch` and becomes `markEntryFailed`
 * with a bare `lastError` — indistinguishable from a transient posting error,
 * even though it is expected business behaviour that a human must act on.
 *
 * So this never throws. It returns which of the three things happened, and the
 * caller records it durably.
 */
export type DeferredAuthorityOutcome =
  /**
   * The customer's commitment is LIVE again, and it was verified so before
   * this value was returned: a successor episode exists, its root is OPEN, the
   * source row is live, the maintained pointer names that episode, and the
   * vehicle projection agrees.
   *
   * ⚠️ SCRUM-208 c15808 — THIS LITERAL USED TO MEAN THREE DIFFERENT THINGS.
   * It was returned for "the car was freed", for "the car was already free",
   * and for "nothing needed doing" — none of which is a restoration, and all
   * of which were being written into `pendingAccountingEvents.authorityOutcome`
   * as if a customer's deal had come back. An audit field that says RESTORED
   * where nothing was restored is worse than no field: the pre-Phase-3 state
   * was merely silent, and this asserted something false. RESTORED now means
   * restored, and the other cases have their own names below.
   */
  | {
      outcome: "RESTORED";
      rootId: Id<"commitmentRoots">;
      claimId: Id<"vehicleCommitmentClaims">;
    }
  /**
   * There was nothing to restore, and that is a lawful answer — the money had
   * already left the business, the deal never ended for the reason given, the
   * car has since been sold, or the source predates the canonical model.
   *
   * The accounting reversal stands either way. This is not a failure; it is
   * the honest name for "the authority did not need to act".
   */
  | { outcome: "ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS"; detail: string }
  /**
   * The organization is not on the canonical authority, so no canonical
   * restoration could be attempted.
   *
   * ⚠️ THE MAJORITY CASE, AND IT MUST NOT MASQUERADE AS EITHER NEIGHBOUR.
   * Activation is per organization and SCRUM-201 owns the cutover, so most
   * orgs will report this for as long as that is true. Reporting it as
   * RESTORED would claim work nobody did; reporting it as NO_RESTORABLE_BASIS
   * would claim the records were examined and found wanting, when they were
   * never examined at all.
   */
  | { outcome: "AUTHORITY_WITHHELD_CANONICAL_UNAVAILABLE"; detail: string }
  /**
   * Another basis legitimately still holds the car — a finance application
   * mid-flight, a live reservation, a rival deal. The reversal stands and the
   * vehicle does not move. **A rival never has its vehicle taken.**
   */
  | { outcome: "ACCOUNTING_REVERSED_NO_AUTHORITY_RIVAL"; rootId: Id<"commitmentRoots"> }
  /**
   * Two OPEN roots on one car. Refusing to choose stays correct, but it must
   * be a DURABLE, findable repair condition — not a retry that will fail
   * identically forever with a message nobody can distinguish.
   */
  | { outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_AMBIGUOUS"; detail: string }
  /**
   * The canonical records contradict each other, and it was found BEFORE any
   * authority write was made.
   *
   * ⚠️ PRE-WRITE ONLY (SCRUM-208 c16000). This is a diagnosis a person can act
   * on, reached by the pre-flight while nothing has been written, so reporting
   * it durably is exactly right. It is ranked above every other outcome
   * because it is the only one saying the data itself needs a person.
   *
   * ⚠️ IT NO LONGER CARRIES POST-WRITE FAILURES, AND MUST NOT BE MADE TO. Once
   * the successor root and claim exist, a broken invariant throws instead, so
   * the transaction rolls back and there is no state left to describe. Routing
   * that case back through this outcome would re-introduce exactly the
   * committed half-restoration that real-Convex evidence caught on 249bea1cb.
   */
  | { outcome: "ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_INCONSISTENT"; detail: string }
  /**
   * The settlement kept failing for a TECHNICAL reason and the execution
   * budget is spent.
   *
   * ⚠️ SCRUM-208 c15825 — THIS IS NOT `BLOCKED_INCONSISTENT`, AND CONFLATING
   * THEM WAS A FALSE AUDIT RECORD. "The canonical records contradict each
   * other" is a DIAGNOSIS: a person knows what to repair. "Five settlement
   * executions failed unexpectedly" is an ABSENCE of diagnosis: nobody knows
   * what the authority state is, only that we stopped trying. Both need a
   * human, and they need different humans doing different things.
   *
   * Never produced by a settlement branch — settlement returns typed answers
   * and rolls back on anything else. Produced only by the observer, from
   * counted ACTUAL failed executions.
   */
  | { outcome: "ACCOUNTING_REVERSED_AUTHORITY_RETRY_EXHAUSTED"; detail: string }
  /**
   * The organization entered irreversible destructive-purge lifecycle before
   * the active settlement could execute, so settlement was permanently
   * abandoned — having performed zero authority and zero economic writes.
   *
   * ⚠️ THIS IS A STATEMENT ABOUT THE ORGANIZATION, NOT ABOUT THE RECORDS, AND
   * THAT IS WHY IT NEEDED ITS OWN NAME (SCRUM-302). Its three nearest
   * neighbours each assert something that was never established here:
   * RETRY_EXHAUSTED says repeated executions failed and the budget is spent
   * (none failed, and none was spent); BLOCKED_INCONSISTENT says the canonical
   * records contradict each other (nothing read them); and
   * CANONICAL_UNAVAILABLE says the organization is not on the canonical
   * authority under SCRUM-201's cutover, which is an activation fact and has
   * nothing to do with lifecycle.
   *
   * ⚠️ TRUTHFUL FOR AN INTERVAL, NOT A RETENTION GUARANTEE. The destructive
   * purge deletes `commitmentAuthorityWork` and `commitmentAuthorityAttempt`
   * (`adminOrgs.ts` manifest). This outcome describes the row honestly while
   * it still exists; it is not a claim that the fact survives the purge.
   */
  | { outcome: "ACCOUNTING_REVERSED_AUTHORITY_ABANDONED_ORG_PURGED"; detail: string };

/** The detail string an outcome carries, when it carries one. */
export function authorityOutcomeDetail(outcome: DeferredAuthorityOutcome): string | undefined {
  return "detail" in outcome ? outcome.detail : undefined;
}

/**
 * Which outcome must survive when one cancellation settles several cars.
 *
 * A condition needing human repair outranks one that merely reports the car is
 * still legitimately held, which outranks "nothing was examined", which
 * outranks "examined, nothing to do", which outranks a clean restoration.
 *
 * Defined beside the taxonomy rather than in the outbox, because BOTH
 * cancellation paths rank outcomes and a second copy of this order is a second
 * opinion about which condition is worse.
 */
export const AUTHORITY_SEVERITY: Record<DeferredAuthorityOutcome["outcome"], number> = {
  RESTORED: 0,
  // Examined, and there was lawfully nothing to put back.
  ACCOUNTING_REVERSED_NO_RESTORABLE_BASIS: 1,
  // NOT examined at all — the organization is not on the canonical authority.
  // Ranked above "nothing to restore" because the two are different claims:
  // one says the records were read, the other says they were not.
  AUTHORITY_WITHHELD_CANONICAL_UNAVAILABLE: 2,
  ACCOUNTING_REVERSED_NO_AUTHORITY_RIVAL: 3,
  ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_AMBIGUOUS: 4,
  // Above ambiguity: two open roots is a decision a human must make, but
  // contradictory records are a database a human must repair.
  ACCOUNTING_REVERSED_AUTHORITY_BLOCKED_INCONSISTENT: 5,
  // ⚠️ ABOVE EVEN A CONTRADICTION, AND THE RANKING IS DELIBERATE. Every
  // outcome below this line is CHARACTERIZED: something read the records and
  // can say what is wrong with them. This one says only that the settlement
  // stopped executing successfully and nobody knows what the authority state
  // is. An unknown must never be buried by a clean sibling in the worst-of
  // summary — which is the only thing this ordering decides.
  ACCOUNTING_REVERSED_AUTHORITY_RETRY_EXHAUSTED: 6,
  // ⚠️ SCRUM-302 — RANKED HIGHEST FOR EXACTLY ONE REASON, AND IT IS NOT
  // "WORSE ACCOUNTING". This ordering decides only which fact survives the
  // worst-of summary when one reversal settles several cars. A permanent
  // lifecycle abandonment must never be buried by a sibling that restored
  // cleanly, because the summary would then report a tidy restoration for an
  // event on which one car's authority was abandoned outright. It says
  // nothing about which condition is financially graver.
  ACCOUNTING_REVERSED_AUTHORITY_ABANDONED_ORG_PURGED: 7,
};

/**
 * The ONE outcome that must be recorded for a set of them.
 *
 * ⚠️ THE ORDER ROWS ARRIVE IN MUST NOT MATTER. Recording a clean restoration
 * over a blocked one because the clean car happened to be settled last is how
 * a repair condition disappears.
 */
export function worstAuthorityOutcome(
  outcomes: ReadonlyArray<DeferredAuthorityOutcome>
): DeferredAuthorityOutcome | null {
  let worst: DeferredAuthorityOutcome | null = null;
  for (const outcome of outcomes) {
    if (!worst || AUTHORITY_SEVERITY[outcome.outcome] > AUTHORITY_SEVERITY[worst.outcome]) {
      worst = outcome;
    }
  }
  return worst;
}
