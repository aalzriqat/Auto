import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { ConvexError } from "convex/values";
import { liveApprovalsOfCustomer } from "./cashBalanceTermsLock";
import { toMinorUnits } from "./money";

/**
 * SCRUM-858 S1 (owner ruling SCRUM-858#c23884): which named opening deposits a sale
 * of one vehicle to one customer takes. READ-ONLY, and the single source of that
 * decision, so the pre-write cash pay-first check (`cashSalePilotGate.ts`) and the
 * writer (`openingDepositApplication.ts`) cannot disagree about what a sale consumes.
 *
 * What it takes and what it leaves, stated so nobody has to infer it:
 *   - RESERVATION deposits only. A security deposit is the customer's refundable
 *     guarantee, not a payment for a car, so nothing here spends it.
 *   - A row naming a VIN is taken only by a sale of that VIN. A row naming none is
 *     customer credit and is taken by the customer's sale.
 *   - A row is taken whole or not at all, and never beyond what the customer was
 *     billed. A row that does not fit stays HELD for a later sale.
 *   - SCRUM-968 round 8: a balance approval OWNS the rows its terms counted (`openingDepositIds`, recorded when it is approved).
 *     The approved deal takes exactly those and nothing released or added since; every other sale leaves every row any live
 *     approval of the customer holds (handed over or not), so it sees less cover and pay-first refuses it.
 *
 * Imports only types, `./money`, `convex/values` and the terms lock (itself a leaf over the approval refusal), so the
 * gate and the writer can both import it without creating a cycle.
 */

/** A customer holding more than this many opening rows is an anomaly, not a workload. */
const MAX_OPENING_ROWS_PER_CUSTOMER = 100;

export type OpeningDepositPick = { deposit: Doc<"deposits">; rowMinor: number };

type OpeningRowQuery = { orgId: Id<"organizations">; customerId: Id<"customers">; vehicleId: Id<"vehicles">; currency: string };

/** The customer's HELD reservation rows a sale of `vehicleId` could take, before any approval is considered. */
export async function eligibleOpeningRows(ctx: QueryCtx | MutationCtx, args: OpeningRowQuery): Promise<Doc<"deposits">[]> {
  const eligible: Doc<"deposits">[] = [];
  let seen = 0;
  for await (const deposit of ctx.db
    .query("deposits")
    .withIndex("by_org_customer", (q) => q.eq("orgId", args.orgId).eq("customerId", args.customerId))) {
    if (++seen > 10 * MAX_OPENING_ROWS_PER_CUSTOMER) {
      throw new ConvexError("This customer has too many deposits to apply opening deposits safely. Review them first.");
    }
    if (
      deposit.origin !== "OPENING" ||
      deposit.status !== "HELD" ||
      deposit.openingRefundReservation !== undefined ||
      deposit.isDeleted === true ||
      deposit.openingDepositKind !== "RESERVATION" ||
      (deposit.vehicleId !== undefined && deposit.vehicleId !== args.vehicleId) ||
      (deposit.currency ?? args.currency) !== args.currency
    ) {
      continue;
    }
    eligible.push(deposit);
  }
  return eligible;
}

/**
 * Whether a live approval holds `row` against every other sale. An approval that recorded its rows holds exactly those; one with
 * nothing recorded (a legacy row) is NOT an empty list: it holds every row it could count (a row naming no VIN, or its own VIN).
 */
const holds = (approval: Doc<"cashSaleBalanceApprovals">, row: Doc<"deposits">): boolean =>
  approval.openingDepositIds === undefined
    ? row.vehicleId === undefined || row.vehicleId === approval.vehicleId
    : approval.openingDepositIds.includes(row._id);

export async function selectOpeningDepositsForSale(
  ctx: QueryCtx | MutationCtx,
  args: OpeningRowQuery & {
    /** The asking sale's own quote: it finds the sale's own live approval, if any. */
    quoteId?: Id<"quotes">;
    /** What the customer was billed and has not already covered by another deposit. */
    capMinor: number;
  }
): Promise<OpeningDepositPick[]> {
  if (!Number.isSafeInteger(args.capMinor) || args.capMinor <= 0) return [];

  let eligible = await eligibleOpeningRows(ctx, args);
  if (eligible.length === 0) return [];
  const live = await liveApprovalsOfCustomer(ctx, args.orgId, args.customerId, args.quoteId);
  if (live.kind === "AMBIGUOUS") return [];
  if (live.kind === "OWN") {
    // The approved deal takes exactly the rows its terms were approved with, never one released or added since. A legacy approval
    // with nothing recorded keeps taking what the live set gives it, as it did before rows were recorded.
    const recorded = live.approval.openingDepositIds;
    if (recorded !== undefined) eligible = eligible.filter((row) => recorded.includes(row._id));
  } else {
    eligible = eligible.filter((row) => !live.approvals.some((approval) => holds(approval, row)));
  }
  if (eligible.length === 0) return [];
  const customer = await ctx.db.get(args.customerId);
  if (!customer || customer.orgId !== args.orgId || customer.isDeleted) return [];

  // The car's own reservation first, then the customer credit; oldest first within each.
  eligible.sort((a, b) => {
    const aNamed = a.vehicleId === args.vehicleId ? 0 : 1;
    const bNamed = b.vehicleId === args.vehicleId ? 0 : 1;
    return aNamed - bNamed || a._creationTime - b._creationTime;
  });

  const picks: OpeningDepositPick[] = [];
  let remainingMinor = args.capMinor;
  for (const deposit of eligible) {
    const rowMinor = deposit.amountMinor ?? toMinorUnits(deposit.amount, args.currency);
    if (rowMinor <= 0 || rowMinor > remainingMinor) continue;
    picks.push({ deposit, rowMinor });
    remainingMinor -= rowMinor;
  }
  return picks;
}
