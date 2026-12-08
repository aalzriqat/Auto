/**
 * SCRUM-1120 — the single acting-root decision (M1) and the acquirability check,
 * moved verbatim from `convex/commitments.ts`.
 */

import { ConvexError } from "convex/values";
import { assertAcquisitionTargetLive } from "../vehicleLiveness";
import { hasPendingDisposition } from "../depositCancellationPending";
import { Doc, Id } from "../../_generated/dataModel";
import { MutationCtx, QueryCtx } from "../../_generated/server";
import { resolveOwnership, reservationIsLive } from "./ownership";
import type { CommitmentLineage, ActingRoot } from "./ownership";
import { COMMITMENT_MESSAGES } from "./messages";

/**
 * ⚠️ THE ONLY PLACE THAT DECIDES WHICH ROOT AN OPERATION ACTS UNDER.
 *
 * Every acquisition writer in the system routes through here. The return type
 * is deliberately four-valued: the previous design returned a nullable root
 * id, and every caller independently read `null` as "then open a new one" —
 * which is how a car acquired a second root while its first was still alive.
 * OPEN_NEW is now a decision this function makes, never a fallback a caller
 * invents.
 *
 * The rules, in order:
 *
 *   1. Ambiguous ownership REFUSES. Two OPEN roots is corrupt state.
 *   2. A NAMED ADOPTION IS VALIDATED BEFORE ANY OTHER PROOF, and an invalid one
 *      REFUSES outright — never laundered by a different field that would have
 *      joined on its own.
 *   3. A FREE car OPENS a new root — the only circumstance in which that is
 *      correct — but ONLY once every proof it was handed has been proved.
 *   4. A car this deal already holds is JOINED, proven by lineage.
 *   5. Anything else REFUSES, including the SAME CUSTOMER opening a second
 *      independent deal on the same car (I2, c14865: same customer never
 *      implies same deal).
 *
 * ⚠️ WHERE PROOF VALIDATION SITS, AND WHY IT IS NOT EVERYWHERE. It guards the
 * two decisions that WRITE root metadata — OPEN_NEW, which persists the quote
 * and the reservation it was handed, and ADOPT_RESERVATION, which re-heads a
 * root onto the presented quote. A JOIN persists nothing and already binds
 * every proof to the root it names, so gating it as well would refuse
 * legitimate work: a car that has since left its quote must still be able to
 * resolve the money sitting on it, and a false refusal there is as much a
 * defect as a false admission.
 */
export async function resolveActingRoot(
  ctx: QueryCtx | MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    lineage: CommitmentLineage;
    /**
     * The customer this operation is being carried out for, where the door
     * knows it independently of a quote.
     *
     * ⚠️ NOT PROOF, AND NEVER TREATED AS PROOF. It never selects a root and it
     * can never widen what an operation may do — it can only narrow it. Where a
     * quote is also presented, the QUOTE ROW wins and a disagreement between
     * the two refuses outright.
     */
    actingCustomerId?: Id<"customers"> | null;
    /** Overrides the generic refusal wording at doors that need their own. */
    refusalMessage?: string;
  }
): Promise<ActingRoot> {
  // ⚠️ ONE CLOCK READING FOR THE WHOLE DECISION, taken before anything is
  // consulted. Adoption and generic lineage can both weigh the same
  // reservation, and reading the clock separately in each would let one branch
  // call a proof live and the next call it expired a millisecond later — a
  // decision that contradicts itself inside a single call.
  //
  // It is a `Date.now()` in a function typed for `QueryCtx` too, which would
  // bound a Convex query's cache lifetime. Every production caller is a
  // mutation (`deposits.create`, `applications.createFromQuote`,
  // `vehicles.createReservation`), where there is no cache to bound; the query
  // context exists for tests and read-only callers.
  const decisionNow = Date.now();

  // ⚠️ SCRUM-712: BEFORE ownership, JOIN, adoption or OPEN_NEW. An undecided
  // cancelled-sale deposit share locks the car for everybody, the cancelled
  // customer included, and for every authority version: this reads the
  // disposition table, not the V1 kernel, so a LEGACY organization is covered.
  // `acquireVehicle`, `assertAcquirable` and `assertSaleMayCompleteForVehicle`
  // all reach this function, so they inherit the refusal.
  if (await hasPendingDisposition(ctx, args.orgId, args.vehicleId)) {
    return { decision: "REFUSE", message: COMMITMENT_MESSAGES.pendingDepositDisposition };
  }

  const ownership = await resolveOwnership(ctx, args.orgId, args.vehicleId);

  if (ownership.kind === "AMBIGUOUS") {
    return { decision: "REFUSE", message: COMMITMENT_MESSAGES.ambiguousOwnership };
  }

  const held = ownership.kind === "OWNED" ? ownership.root : null;
  const refuse: ActingRoot = {
    decision: "REFUSE",
    message: args.refusalMessage ?? COMMITMENT_MESSAGES.heldByAnotherDeal,
  };

  // ── THE ACTING PRINCIPAL — WHOSE DEAL IS ASKING ───────────────────────────
  //
  // Read from the QUOTE ROW, never from an argument. A caller-supplied customer
  // id proves nothing, because supplying one is exactly what a rival would do.
  //
  // ⚠️ This is NOT the (customerId, vehicleId) inference I2 forbids, and the
  // difference is the whole point. Identity is still established ONLY by
  // explicitly named evidence; the principal is consulted afterwards, to decide
  // whether this operation is ALLOWED to act on the deal that evidence points
  // at. A matching customer never grants a join by itself — contract 1.2, the
  // same customer's second independent deal on the same car, still refuses.
  const actingQuote = args.lineage.quoteId ? await ctx.db.get(args.lineage.quoteId) : null;
  const quotePrincipal =
    actingQuote && actingQuote.orgId === args.orgId ? actingQuote.customerId : null;
  // Two statements of who is acting that disagree are contradictory evidence,
  // not a choice to be made. Refuse rather than pick the convenient one.
  if (
    quotePrincipal &&
    args.actingCustomerId &&
    String(quotePrincipal) !== String(args.actingCustomerId)
  ) {
    return refuse;
  }
  const actingPrincipal = quotePrincipal ?? args.actingCustomerId ?? null;

  // ── 1. A NAMED ADOPTION IS AN AFFIRMATIVE CLAIM, SO IT IS ALWAYS CHECKED ──
  //
  // Before ownership is even consulted for a FREE car, and before any other
  // proof gets a chance to join. Supplying an adoption argument asserts
  // something about the world; if the assertion is false the operation is
  // wrong, whatever else it could have proven.
  if (args.lineage.adoptReservationId) {
    // ⚠️ THE QUOTE IS ABOUT TO BECOME THE ROOT'S HEAD REVISION, so it is proved
    // BEFORE the adoption can grant that. `acquireVehicle` patches
    // `headQuoteId` on every ADOPT_RESERVATION, and a quote that is foreign,
    // dangling or simply not about this car has proven nothing that entitles it
    // to be written there.
    if (args.lineage.quoteId && !quoteProofIsValid(actingQuote, args.orgId, args.vehicleId)) {
      return { decision: "REFUSE", message: COMMITMENT_MESSAGES.unprovableLineage };
    }
    const adoption = await resolveAdoption(ctx, {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      adoptReservationId: args.lineage.adoptReservationId,
      held,
      actingQuote,
      actingPrincipal,
      decisionNow,
      refuse,
    });
    // `null` means the claim is about a DIFFERENT car of the same deal, the one
    // case where it does not decide this car. Every other outcome is a decision.
    if (adoption) return adoption;
  }

  // ── 2. a FREE car opens a root — the only place that is ever correct ─────
  //
  // ⚠️ AND ONLY ON PROOF THAT HOLDS UP. Everything the caller handed in is
  // about to be written onto a brand-new root, so this is the last point at
  // which a false claim can still be refused instead of persisted.
  if (!held) {
    const unprovable = await validateLineageProofs(ctx, {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      lineage: args.lineage,
      actingQuote,
      actingPrincipal,
      decisionNow,
    });
    if (unprovable) return unprovable;
    return { decision: "OPEN_NEW" };
  }

  // ── 3. AN UNATTRIBUTED OPERATION MAY NOT ACT ON A HELD CAR ───────────────
  //
  // ⚠️ ABSENCE IS NOT "NO CONTRADICTION". ABSENCE IS A REFUSAL.
  //
  // The participant check below can only compare two things it has. Written as
  // `if (actingPrincipal && …)` it therefore passed silently whenever nobody
  // had been established at all, and the lineage branches under it went on to
  // JOIN a held root for an operation with no attributable deal behind it.
  // Genuine evidence, no one accountable for presenting it.
  //
  // No shipped caller could reach that — all five supply a principal — but this
  // is the exported authority contract, and Phase 2 and Phase 3 add callers.
  // A guard that is safe only because of who happens to call it today is not a
  // guard.
  //
  // A FREE car is deliberately NOT affected: it is decided above, and opening a
  // root remains the one place that is correct without lineage.
  if (!actingPrincipal) return refuse;

  // ── 4. PARTICIPANT CONSISTENCY, CHECKED ONCE FOR EVERY PROOF BELOW ───────
  //
  // ⚠️ Explicit evidence SELECTS a root. It does not entitle whoever presents
  // it to act on that root. Those are different questions, and answering only
  // the first is what let one deal reuse another's proof: a quote, a deposit
  // or a reservation belonging to somebody else is still a real row, and every
  // check that asked "is this evidence genuine?" said yes.
  //
  // Checked HERE rather than inside each branch so a proof added later cannot
  // quietly arrive without it.
  //
  // ⚠️ This does not weaken I2. It can only REFUSE — never select a root, never
  // admit one. A second independent deal for the SAME customer on the same car
  // passes this check and is still refused below, for want of lineage
  // (contract 1.2). Same customer remains no evidence at all of the same deal.
  if (String(actingPrincipal) !== String(held.customerId)) {
    return refuse;
  }

  // ── 5. Lineage proof: does the presented evidence belong to THIS root? ────
  //
  // ⚠️ Checked against the ROOT, never against the customer. Two deals for one
  // customer on one car are two deals, and the second must wait for the first.
  if (args.lineage.reservationId && held.originReservationId === args.lineage.reservationId) {
    return { decision: "JOIN", rootId: held._id };
  }
  // ── deposit proof: an episode of THIS root rests on that very deposit ────
  //
  // Presenting a deposit id says "the deal that holds this car is the one this
  // money is on". Verified against the root's own live episodes, never against
  // the customer.
  //
  // Whose deposit it is has already been settled above, for this and every
  // other proof alike.
  if (args.lineage.depositId) {
    for await (const claim of ctx.db
      .query("vehicleCommitmentClaims")
      .withIndex("by_root_status", (q) => q.eq("rootId", held._id).eq("status", "ACTIVE"))) {
      if (claim.depositId && String(claim.depositId) === String(args.lineage.depositId)) {
        return { decision: "JOIN", rootId: held._id };
      }
    }
  }

  if (args.lineage.quoteId) {
    if (!actingQuote || actingQuote.orgId !== args.orgId) return refuse;
    // ⚠️ THE ROOT NAMES ITS QUOTE, NOT THE OTHER WAY ROUND, AND THE FIRST
    // VERSION OF THIS HAD IT BACKWARDS.
    //
    // A quote can only name ONE root, but a MULTI-VEHICLE deal is one quote
    // across SEVERAL roots — one per physical car. Reading the association
    // from the quote therefore recognised only the first car of the deal and
    // refused the deal its own second car. The bounded suite caught it at the
    // first real door it touched.
    //
    // Each root records the revision it is known by, so the same quote proves
    // lineage against every root of its deal.
    if (held.headQuoteId && String(held.headQuoteId) === String(args.lineage.quoteId)) {
      return { decision: "JOIN", rootId: held._id };
    }
  }
  return refuse;
}

/** Does this quote actually cover that car? Single- and multi-vehicle alike. */
function quoteCoversVehicle(quote: Doc<"quotes"> | null, vehicleId: Id<"vehicles">): boolean {
  if (!quote || quote.supersededAt !== undefined) return false;
  const items = quote.vehicleItems ?? [{ vehicleId: quote.vehicleId }];
  return items.some((item) => String(item.vehicleId) === String(vehicleId));
}

/** A presented quote is proof for a car only if it is real, ours, and about it. */
function quoteProofIsValid(
  quote: Doc<"quotes"> | null,
  orgId: Id<"organizations">,
  vehicleId: Id<"vehicles">
): boolean {
  return !!quote && quote.orgId === orgId && quoteCoversVehicle(quote, vehicleId);
}

/**
 * ⚠️ A SUPPLIED LINEAGE FIELD IS AN AFFIRMATIVE CLAIM, AND A FREE VEHICLE DOES
 * NOT TURN BAD EVIDENCE INTO GOOD EVIDENCE.
 *
 * The first version proved a lineage field only where it was USED to join, so
 * a car nobody held took the OPEN_NEW branch before any of it ran, and
 * `openRoot` persisted whatever it was handed. A quote from another
 * dealership, a dangling id, a quote that does not include this car at all —
 * each became the new root's `headQuoteId`.
 *
 * The reservation half is worse than untidy metadata. Adoption rule (c) admits
 * whoever OWNS the reservation a root claims to have come from, so a root
 * opened with a stranger's `originReservationId` hands that stranger a door
 * into it: they present their own quote and their own reservation, both real,
 * and the root is re-headed onto their deal.
 *
 * ⚠️ THIS NARROWS. IT NEVER IDENTIFIES. No branch here selects, admits or
 * invents a root — every outcome is "carry on" or REFUSE. Root identity stays
 * server-owned (I2).
 *
 * Participant consistency is enforced wherever a principal is known. Where one
 * is NOT known nothing can be persisted either, and that is structural rather
 * than circumstantial: `openRoot` is reachable only through `acquireVehicle`,
 * whose `customerId` is a required argument passed straight through as the
 * acting principal. A caller with no principal can obtain a decision; it cannot
 * obtain a root.
 */
async function validateLineageProofs(
  ctx: QueryCtx | MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    lineage: CommitmentLineage;
    actingQuote: Doc<"quotes"> | null;
    actingPrincipal: Id<"customers"> | null;
    /** The single clock reading for this decision. See `resolveActingRoot`. */
    decisionNow: number;
  }
): Promise<ActingRoot | null> {
  const refuse: ActingRoot = {
    decision: "REFUSE",
    message: COMMITMENT_MESSAGES.unprovableLineage,
  };

  // ── the quote ───────────────────────────────────────────────────────────
  //
  // WHOSE quote it is has already been settled: a quote naming a different
  // customer than the operation is contradictory evidence and refused above.
  // What is left is whether the row is real, ours, and about THIS car.
  if (args.lineage.quoteId && !quoteProofIsValid(args.actingQuote, args.orgId, args.vehicleId)) {
    return refuse;
  }

  // ── the reservation ─────────────────────────────────────────────────────
  //
  // Real, ours, still live, FOR this car, and this deal's. A released or
  // converted reservation is no longer a deal anyone can act for — a converted
  // one continues through the quote it was adopted onto, which is what
  // re-heading exists for, never through the spent reservation.
  //
  // ⚠️ AND "LIVE" IS TIME-BASED, NOT STATUS-ONLY. `reservationIsLive` is the
  // one place that rule is written; testing `status` here alone is what let an
  // expired reservation open a root during the sweep's window.
  if (args.lineage.reservationId) {
    const reservation = await ctx.db.get(args.lineage.reservationId);
    if (!reservation || reservation.orgId !== args.orgId) return refuse;
    if (!reservationIsLive(reservation, args.decisionNow)) return refuse;
    if (String(reservation.vehicleId) !== String(args.vehicleId)) return refuse;
    if (args.actingPrincipal && String(reservation.customerId) !== String(args.actingPrincipal)) {
      return refuse;
    }
  }

  // ── the deposit ─────────────────────────────────────────────────────────
  //
  // ⚠️ `deposit.vehicleId` IS NOT THE WHOLE ANSWER. A multi-vehicle deposit
  // names one car in that column and holds several; the per-vehicle
  // relationship is the join row. Reading the column alone would refuse a deal
  // its own second car — so the row is consulted, by one indexed lookup rather
  // than a walk of the deposit's history.
  if (args.lineage.depositId) {
    const depositId = args.lineage.depositId;
    const deposit = await ctx.db.get(depositId);
    if (!deposit || deposit.orgId !== args.orgId) return refuse;
    if (deposit.isDeleted === true) return refuse;
    if (args.actingPrincipal && String(deposit.customerId) !== String(args.actingPrincipal)) {
      return refuse;
    }
    if (String(deposit.vehicleId) !== String(args.vehicleId)) {
      const onThisCar = await ctx.db
        .query("depositVehicleHolds")
        .withIndex("by_deposit_vehicle", (q) =>
          q.eq("depositId", depositId).eq("vehicleId", args.vehicleId)
        )
        .first();
      if (!onThisCar) return refuse;
    }
  }

  return null;
}

/**
 * ⚠️ EXPLICIT EVIDENCE IDENTIFIES A DEAL. IT DOES NOT AUTHORIZE ONE DEAL TO
 * TAKE ANOTHER.
 *
 * The first version of adoption checked that the named reservation was real,
 * live, on this car and this root's origin — and then handed over the root.
 * Every one of those is a check on the RESERVATION; none asked who was doing
 * the adopting. So customer B could present B's own quote together with
 * customer A's reservation and have A's root re-headed onto B's quote. One car,
 * one root, `customerId` still reading A: every count a test might take stayed
 * correct while the deal quietly changed hands.
 *
 * The rules, and each is fail-closed:
 *
 *   a. the reference must be REAL, in this org, and still LIVE — which is
 *      ACTIVE *and* not past its `expiresAt`, because the sweep that
 *      materialises expiry runs on a cron and lags the truth;
 *   b. the adopter's principal must be the reservation's own customer, read
 *      from rows on the server;
 *   c. on the car the reservation is FOR, it must be the reservation this car's
 *      open root actually came from;
 *   d. on any OTHER car, the claim is only coherent if the acting quote covers
 *      the reservation's car too — one multi-vehicle deal continuing one
 *      reservation. Then it does not decide this car, and ordinary lineage does.
 *
 * ⚠️ (d) IS THE ONE PATH THAT RETURNS `null`, and it is a deliberate narrowing
 * of "an invalid adoption always refuses". A multi-vehicle deal that reserved
 * one of its cars presents the same single `adoptReservationId` for every car on
 * the quote; refusing on the others would break that deal outright. The claim is
 * not ignored — (a) and (b) have already been enforced against it — it is
 * applied to the car it names.
 */
async function resolveAdoption(
  ctx: QueryCtx | MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    adoptReservationId: Id<"vehicleReservations">;
    held: Doc<"commitmentRoots"> | null;
    actingQuote: Doc<"quotes"> | null;
    actingPrincipal: Id<"customers"> | null;
    /** The same clock reading the rest of this decision used. */
    decisionNow: number;
    refuse: ActingRoot;
  }
): Promise<ActingRoot | null> {
  const reservation = await ctx.db.get(args.adoptReservationId);

  // (a) the reference itself — real, ours, and STILL LIVE
  //
  // ⚠️ The same `reservationIsLive` rule as the generic proof, deliberately
  // not a second copy of it. Two subtly different expiry tests in one authority
  // is how the adoption door and the lineage door would drift apart.
  if (!reservation || reservation.orgId !== args.orgId) return args.refuse;
  if (!reservationIsLive(reservation, args.decisionNow)) return args.refuse;

  // (b) the principal — the rival check
  //
  // ⚠️ The first line is deliberately redundant: the comparison below would
  // also refuse, since `String(null)` never equals an id. That is an accident
  // of coercion, not a guarantee, and "no principal REFUSES" is too important
  // to leave resting on one. No shipped door can reach it — both doors that
  // accept an adoption take a REQUIRED `quoteId` — so it is the fail-closed
  // default for the next door, not live behaviour. Contract A.13 pins it.
  if (!args.actingPrincipal) return args.refuse;
  if (String(args.actingPrincipal) !== String(reservation.customerId)) return args.refuse;

  // (c) the car the reservation is for
  if (String(reservation.vehicleId) === String(args.vehicleId)) {
    if (
      args.held &&
      args.held.originReservationId &&
      String(args.held.originReservationId) === String(args.adoptReservationId)
    ) {
      return {
        decision: "ADOPT_RESERVATION",
        rootId: args.held._id,
        reservationId: args.adoptReservationId,
      };
    }
    return args.refuse;
  }

  // (d) another car — coherent only as part of the same multi-vehicle deal
  return quoteCoversVehicle(args.actingQuote, reservation.vehicleId) ? null : args.refuse;
}

/**
 * The refusal, thrown. Doors that cannot proceed without the car call this.
 */
export function throwRefusal(acting: Extract<ActingRoot, { decision: "REFUSE" }>): never {
  throw new ConvexError(acting.message);
}

/**
 * Refuse to take a car out from under a live deal.
 *
 * The decision-only form of `resolveActingRoot`, for a door that must know it
 * MAY act on the car before it starts writing, but is not yet opening the
 * episode itself. Every non-REFUSE decision passes, adoption included.
 *
 * ⚠️ WHAT ACTUALLY ROUTES THROUGH HERE. Acquisition: `deposits.create`,
 * `applications.createFromQuote` and `vehicles.createReservation` — each
 * checking every car on the deal before any side effect, and each following up
 * with `acquireVehicle` once its own row exists. SALE COMPLETION also routes
 * here as of M3, through `assertSaleMayCompleteForVehicle`, which all four
 * completion doors reach via the shared boundary in `utils/saleCompletion.ts`.
 *
 * Still NOT here: trade-ins, and inventory removal — `vehicles.softDelete` uses
 * the stricter `assertVehicleNotCommitted` instead. This comment describes the
 * code rather than the plan, so it is corrected whenever the code moves; it
 * said sale completion was unwired for one commit after M3 wired it.
 */
export async function assertAcquirable(
  ctx: QueryCtx | MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    lineage: CommitmentLineage;
    actingCustomerId?: Id<"customers"> | null;
    message?: string;
    /** A car document the caller already loaded: the liveness check then reads nothing. */
    vehicle?: Doc<"vehicles">;
  }
): Promise<void> {
  // SCRUM-641 (D-35): see `acquireVehicle`.
  await assertAcquisitionTargetLive(ctx, args);
  const acting = await resolveActingRoot(ctx, {
    orgId: args.orgId,
    vehicleId: args.vehicleId,
    lineage: args.lineage,
    actingCustomerId: args.actingCustomerId,
    refusalMessage: args.message,
  });
  if (acting.decision === "REFUSE") throwRefusal(acting);
}
