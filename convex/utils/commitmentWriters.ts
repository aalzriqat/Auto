/**
 * SCRUM-208 — THE WRITER CHOKE for deposit and reservation liveness.
 *
 * ## Why a choke rather than a convention
 *
 * The Phase-3 writer matrix, enumerated from source rather than assumed, is
 * lopsided in a way that explains four rounds of review findings:
 *
 *   commitmentRoots.status        3 writers, then ALL in commitments.ts (the closers are in this file since SCRUM-1120)
 *   vehicleCommitmentClaims       1 writer  (insert-only)
 *   financeApplications.status    1 writer
 *   ---------------------------------------------------------------
 *   deposits.holdActive          12 writers across 5 files
 *   depositVehicleHolds.active   10 writers across 4 files
 *   deposits.status               8 writers across 5 files
 *   vehicleReservations.status    6 writers across 2 files
 *
 * The authority fields have one owner each and have never drifted. The
 * liveness fields have a dozen owners each, three of them raw
 * `ctx.db.patch(reservation.depositId, { holdActive: false })` calls reaching
 * in from `vehicles.ts` — outside the deposit module, sharing no helper with
 * it, and invisible to anyone reading `deposits.ts` to learn how a hold ends.
 *
 * "Remember to cascade everywhere" was never going to hold across that
 * surface. So the write goes through one function, and
 * `scripts/commitmentWriteGuard.ts` fails CI when a new one appears outside
 * it.
 *
 * ## What a stale flag actually costs
 *
 * A `holdActive: true` left behind on a released reservation is not cosmetic.
 * `hasLiveCommitmentBasis` reads it, `releaseRootIfNoLiveBasis` refuses to
 * close the root while it is set, and the vehicle is then STUCK OPEN with
 * nobody holding it — unreachable by any operator door, because the doors that
 * could release it all require the reservation to still be ACTIVE.
 */

import { Doc, Id } from "../_generated/dataModel";
import { MutationCtx } from "../_generated/server";
import { ConvexError } from "convex/values";
import { AuthorityDecisionContext } from "./commitmentKernel";
import { evidenceRef, evidenceOf } from "./commitments/evidence";
import type { CommitmentEvidence } from "./commitments/evidence";
import { openRootForFinalization, hasLiveCommitmentBasis } from "./commitments/liveBasis";
import { COMMITMENT_MESSAGES } from "./commitments/messages";

/**
 * Lift the vehicle hold carried by a reservation's own deposit.
 *
 * The one shape shared by every door that ends a reservation — manual release,
 * the inline sweep in `createReservation`, and the cron sweep. Each of those
 * previously carried its own copy of this four-part precondition, which is
 * three chances for the next edit to change one and miss two.
 *
 * ⚠️ THE HOLD IS LIFTED; THE MONEY IS NOT RESOLVED. Expiry and release end the
 * VEHICLE hold only. Whether the عربون is refunded or forfeited stays a
 * manager's decision through `deposits.release`, exactly as it is for every
 * other deposit resolution. Nothing here may decide it.
 *
 * ⚠️ NOT REACHED FOR A DEPOSIT IN ANOTHER TENANT, and not for one already
 * resolved. Returning null rather than throwing is deliberate: a reservation
 * whose deposit was already voided is ordinary history, not an error, and the
 * cron sweep must not take other dealerships down over it.
 *
 * @returns the deposit whose hold was lifted, or null if nothing was written.
 */
export async function releaseReservationDepositHold(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    reservation: Doc<"vehicleReservations">;
    /** Diagnosis only. Nothing may make a decision on this text. */
    reason: string;
  }
): Promise<Doc<"deposits"> | null> {
  if (!args.reservation.depositId) return null;

  const deposit = await ctx.db.get(args.reservation.depositId);
  if (!deposit) return null;
  if (deposit.orgId !== args.orgId) return null;
  if (deposit.status !== "HELD" || !deposit.holdActive) return null;

  await ctx.db.patch(deposit._id, { holdActive: false });
  return deposit;
}

/**
 * Put a DIRECT deposit's vehicle hold back, once its reversing journal posted.
 *
 * ⚠️ THIS IS THE OTHER HALF OF A DEFERRED CANCELLATION. The cancellation
 * deliberately left `holdActive` false while the reversal sat in the outbox,
 * because on a single-vehicle deposit that flag IS the car hold and setting it
 * early holds a car against an entry the ledger still shows posted. This is
 * where it comes back — and only from the outbox, only once the entry exists.
 *
 * ⚠️ ONLY FOR THE DIRECT REPRESENTATION. A sliced deposit's cars are held by
 * its `depositVehicleHolds` rows, and a slice does not go back on hold at all:
 * it waits for a manager to choose between refund and re-allocation.
 *
 * @returns the deposit whose hold was reinstated, or null if nothing was written.
 */
export async function reinstateDirectDepositHold(
  ctx: MutationCtx,
  args: { orgId: Id<"organizations">; depositId: Id<"deposits"> }
): Promise<Doc<"deposits"> | null> {
  const deposit = await ctx.db.get(args.depositId);
  if (!deposit) return null;
  if (deposit.orgId !== args.orgId) return null;
  // Money that has left the business is never re-held; a row already holding
  // its car needs nothing.
  if (deposit.status !== "HELD") return null;
  // ⚠️ AND A DELETED ROW IS NOT A USABLE SOURCE — SAY IT HERE, BECAUSE THE
  // READER ALREADY DOES.
  //
  // `resolveCanonicalBinding` computes `depositUsable` as
  // `status === "HELD" && isDeleted !== true`. Without this line the writer and
  // its own paired reader disagree about what a usable source is: the write
  // would set `holdActive: true` on a row the binding then reports as not live,
  // committing a successor root, claim and pointer for a source that cannot
  // hold anything — and `canonicalShadowDepositHold` refuses outright on
  // "a deposit still holds a car after being voided or deleted", so the very
  // next canonical read throws.
  //
  // No production door writes `HELD + isDeleted` today: `deposits.voidDeposit`
  // sets VOIDED and `holdActive: false` in the SAME patch, and `deposits` is
  // not in `adminData`'s ADMIN_TABLES, so the raw editor cannot reach it. That
  // is why this is a guard and not a bug fix — but a writer whose admissibility
  // rule is narrower than its reader's is a trap left for whoever adds the next
  // door, and this branch has already been blocked twice by exactly that shape.
  if (deposit.isDeleted === true) return null;
  if (deposit.holdActive === true) return deposit;
  // ⚠️ NEVER FOR A SLICED DEPOSIT, AND NEVER FOR A LEGACY ROW. `undefined` is
  // not `false`: a deposit with no representation class predates the canonical
  // model and its cutover owns it.
  if (deposit.usesVehicleHoldRows !== false) return null;

  await ctx.db.patch(deposit._id, { holdActive: true });
  return await ctx.db.get(deposit._id);
}

/**
 * SCRUM-858 S1: birth of a deposit that was ALREADY HELD on the opening date.
 *
 * ⚠️ THE LIVENESS FIELDS ARE STAMPED HERE, NOT BY THE CALLER. The cash is already
 * inside the opening cash/bank lines, so this row has no quote, no vehicle hold
 * and no commitment claim: `holdActive` is `false` and `usesVehicleHoldRows` is
 * `false` (the DIRECT representation with no hold), stated explicitly because an
 * `undefined` representation is the shape every canonical reader fails closed on.
 * The caller cannot choose either value, so no opening door can create a deposit
 * that holds a car, and the SCRUM-208 ratchet sees one choke site, not a new
 * writer file.
 */
export async function insertOpeningDeposit(
  ctx: MutationCtx,
  fields: Omit<
    Doc<"deposits">,
    "_id" | "_creationTime" | "status" | "holdActive" | "usesVehicleHoldRows" | "origin"
  >
): Promise<Id<"deposits">> {
  return await ctx.db.insert("deposits", {
    ...fields,
    status: "HELD",
    holdActive: false,
    usesVehicleHoldRows: false,
    origin: "OPENING",
  });
}

/** The stored columns for a piece of evidence. */
function evidenceColumns(evidence: CommitmentEvidence) {
  switch (evidence.kind) {
    case "DEPOSIT":
      return { evidenceKind: "DEPOSIT" as const, depositId: evidence.depositId };
    case "FINANCE":
      return { evidenceKind: "FINANCE" as const, applicationId: evidence.applicationId };
    case "RESERVATION":
      return {
        evidenceKind: "RESERVATION" as const,
        reservationId: evidence.reservationId,
        ...(evidence.depositId ? { depositId: evidence.depositId } : {}),
      };
  }
}

/**
 * Open ONE acquisition episode on an ALREADY-DECIDED root.
 *
 * ⚠️ Takes a `rootId`, never a hint. Every caller has been through
 * `resolveActingRoot` before reaching here, which is what makes I1 enforceable
 * in one place instead of assumed in six.
 *
 * A `predecessor` may only be supplied when this episode succeeds one that is
 * already terminal, on the same root, vehicle and defining evidence. Those are
 * checked rather than trusted: a successor that silently changed root or
 * evidence is how history stops meaning anything.
 */
export async function attachEpisode(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    rootId: Id<"commitmentRoots">;
    vehicleId: Id<"vehicles">;
    evidence: CommitmentEvidence;
    createdBy: Id<"users">;
    quoteId?: Id<"quotes"> | null;
    predecessor?: Doc<"vehicleCommitmentClaims">;
  }
): Promise<Id<"vehicleCommitmentClaims">> {
  const { predecessor } = args;
  if (predecessor) {
    if (predecessor.status === "ACTIVE") {
      // ⚠️ SCRUM-208 c15808 — AN ACTIVE CLAIM ON A TERMINAL ROOT IS SUCCEEDABLE.
      //
      // This guard used to refuse any ACTIVE predecessor outright, which made
      // restoration structurally unreachable on the state finalization
      // actually produces. `consumeRootForSale` patches the ROOT and nothing
      // else, and Phase 2's certified contract F.12 pins that deliberately:
      // finalization "neither scans nor patches" the episodes, so a deal with
      // sixty live episodes does not become a sixty-row write. Every claim on
      // a completed sale is therefore still ACTIVE.
      //
      // That is exactly invariant I10 at the top of this file — a claim
      // pointing at a non-OPEN root is stale bookkeeping, not ownership. The
      // refusal below now asks the question I10 already answers: is the DEAL
      // still live? A live episode on a live deal is resolved, not succeeded.
      // A live episode on a finished deal is the ordinary thing a restoration
      // continues.
      const predecessorRoot = await ctx.db.get(predecessor.rootId);
      if (!predecessorRoot || String(predecessorRoot.orgId) !== String(args.orgId)) {
        throw new Error(
          `cannot prove predecessor ${predecessor._id} belongs to a deal in this dealership`
        );
      }
      if (predecessorRoot.status === "OPEN") {
        throw new Error(
          `claim ${predecessor._id} is ACTIVE on OPEN root ${predecessorRoot._id} — a live episode is not succeeded, it is resolved`
        );
      }
    }
    // ⚠️ SAME ROOT, OR THE SAME LINEAGE — PROVEN, NOT ASSUMED.
    //
    // Phase 2 had one rule: a reacquired episode opens a new claim on the SAME
    // root. Phase 3 adds root succession, and a first attempt at reconciling
    // them permitted "the same root, or the root this one directly succeeds".
    // That direct-parent rule is wrong, and it strands dormant evidence
    // permanently: a deposit episode can belong to R0 while finance has since
    // advanced the lineage through R1 to R2. Restoring that deposit onto R2 —
    // or onto an R3 opened from R2 — is legitimate, and the parent-only rule
    // refuses it forever because R0 is two generations back.
    //
    // The real invariant is that both roots are the SAME DEAL: same tenant,
    // same car, same principal, same lineage. Generation distance is not part
    // of it.
    //
    // ⚠️ AND A LEGACY ROOT CANNOT SATISFY IT. Two roots that both lack a
    // lineage id are not thereby in the same lineage — `undefined === undefined`
    // would silently marry two unrelated deals.
    if (String(predecessor.rootId) !== String(args.rootId)) {
      const [target, source] = await Promise.all([
        ctx.db.get(args.rootId),
        ctx.db.get(predecessor.rootId),
      ]);
      if (!target || !source) {
        throw new Error(`cannot prove predecessor ${predecessor._id} shares this deal's lineage`);
      }
      const sameLineage =
        target.lineageRootId !== undefined &&
        source.lineageRootId !== undefined &&
        String(target.lineageRootId) === String(source.lineageRootId) &&
        String(target.orgId) === String(source.orgId) &&
        String(target.vehicleId) === String(source.vehicleId) &&
        String(target.customerId) === String(source.customerId);
      if (!sameLineage) {
        throw new Error(
          `successor root ${args.rootId} is not in the same lineage as predecessor ${predecessor._id} root ${predecessor.rootId}`
        );
      }
    }
    if (String(predecessor.vehicleId) !== String(args.vehicleId)) {
      throw new Error(`successor vehicle does not match predecessor ${predecessor._id}`);
    }
    // ⚠️ KIND FIRST, THEN THE REFERENCE. The tag is the primary fact — a
    // successor that changed kind is a different KIND of claim on the car, and
    // saying so is more useful than reporting the reference mismatch that
    // necessarily follows from it.
    if (predecessor.evidenceKind !== args.evidence.kind) {
      throw new Error(
        `successor kind ${args.evidence.kind} does not match predecessor ${predecessor._id} kind ${predecessor.evidenceKind}`
      );
    }
    if (evidenceRef(evidenceOf(predecessor)) !== evidenceRef(args.evidence)) {
      throw new Error(`successor evidence does not match predecessor ${predecessor._id}`);
    }
  }

  return await ctx.db.insert("vehicleCommitmentClaims", {
    orgId: args.orgId,
    rootId: args.rootId,
    vehicleId: args.vehicleId,
    status: "ACTIVE",
    ...evidenceColumns(args.evidence),
    ...(args.quoteId ? { quoteId: args.quoteId } : {}),
    ...(predecessor ? { restoredFromClaimId: predecessor._id } : {}),
    createdAt: Date.now(),
    createdBy: args.createdBy,
  });
}

/**
 * OPEN -> CONSUMED. The deal completed into a sale.
 *
 * Write-once and monotonic: only an OPEN root is ever transitioned, and a
 * terminal root is invisible to `resolveOwnership`, so a replay is a no-op
 * rather than a rewrite. Nothing here may overwrite an existing `closedAt`,
 * `closedReason` or `consumedBySaleId` — a deal becomes a sale once.
 *
 * FREE VEHICLE: nothing happens, deliberately. A genuine walk-in sale must not
 * cause a root to be invented so finalization has something to close.
 */
export async function consumeRootForSale(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    saleId: Id<"sales">;
    reason: string;
    decisionNow: number;
  }
): Promise<void> {
  const root = await openRootForFinalization(ctx, args.orgId, args.vehicleId);
  if (!root) return;

  // THE SALE MUST BE THIS ORG'S, AND ABOUT THIS CAR. Root provenance is the
  // entry point Phase 3 will use to go from a cancelled sale back to its deal,
  // so a stamp naming another tenant's sale would be worse than no stamp.
  const sale = await ctx.db.get(args.saleId);
  if (!sale || sale.orgId !== args.orgId || String(sale.vehicleId) !== String(args.vehicleId)) {
    throw new ConvexError(COMMITMENT_MESSAGES.saleProvenanceMismatch);
  }

  await ctx.db.patch(root._id, {
    status: "CONSUMED" as const,
    consumedBySaleId: args.saleId,
    closedAt: args.decisionNow,
    closedReason: args.reason,
  });
}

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
export async function releaseRootIfNoLiveBasis(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    vehicleId: Id<"vehicles">;
    reason: string;
    decisionNow: number;
    /** Canonical orgs read the exact ranges. See `hasLiveCommitmentBasis`. */
    decision?: AuthorityDecisionContext;
    /** Forward exact legacy deposit liveness to the final release decision. */
    exactDepositReader?: boolean;
  }
): Promise<void> {
  const root = await openRootForFinalization(ctx, args.orgId, args.vehicleId);
  if (!root) return;

  if (
    await hasLiveCommitmentBasis(ctx, {
      orgId: args.orgId,
      vehicleId: args.vehicleId,
      decisionNow: args.decisionNow,
      ...(args.decision ? { decision: args.decision } : {}),
      ...(args.exactDepositReader ? { exactDepositReader: true } : {}),
    })
  ) {
    return;
  }

  await ctx.db.patch(root._id, {
    status: "RELEASED" as const,
    closedAt: args.decisionNow,
    closedReason: args.reason,
  });
}

export async function releaseRootForDeliveredIdentityCorrection(
  ctx: MutationCtx,
  { app, root, now }: { app: Doc<"financeApplications">; root: Doc<"commitmentRoots">; now: number },
) {
  const current = await openRootForFinalization(ctx, app.orgId, app.vehicleId);
  if (!current || current._id !== root._id) {
    throw new ConvexError("The deal’s vehicle commitment changed. Review the correction again.");
  }
  // The approval checked the exact claim and all other live sources in this transaction.
  // The old episode remains historical. Its terminal root removes its authority.
  await ctx.db.patch(root._id, { status: "RELEASED", closedAt: now, closedReason: "APPROVED_DEAL_SUBSTITUTION" });
  await ctx.db.patch(app._id, { currentCommitmentClaims: [] });
}
