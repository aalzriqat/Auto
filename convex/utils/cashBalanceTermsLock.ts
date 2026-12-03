import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { refuseCashBalanceApproval } from "./cashBalanceApprovalMessages";

/**
 * Bound on the live (APPROVED, not yet consumed) approvals one organisation can hold at once. They are the deals between approval
 * and finalize, a handful at a time; more than this cannot be judged, so the lock REFUSES (fails closed) rather than guess.
 */
const MAX_LIVE_APPROVALS = 200;

export type CashBalanceTermsScope = {
  quoteId?: Id<"quotes">;
  customerId?: Id<"customers">;
  applicationId?: Id<"financeApplications">;
};

/**
 * SCRUM-968 A1: once the car has left under an APPROVED balance, no door may change an input of the cash terms the approval
 * was fingerprinted on (the deposits applied, the promised date): finalize must stay reachable, and an approval that
 * silently stopped covering the deal would strand a handed-over car. A live approval is exactly "APPROVED and not consumed",
 * so a finalized deal (CONSUMED) is never locked. This is keyed to the approval row, not to the switch: with the switch on
 * no approval can be APPROVED, so this is dark in production without its own flag.
 *
 * Cancel is deliberately NOT refused here: it is the exit that unwinds the whole deal.
 */
export async function assertCashBalanceTermsNotLocked(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  scope: CashBalanceTermsScope
): Promise<void> {
  await refuseWhenLive(ctx, orgId, (approval) =>
    approval.applicationId === scope.applicationId || approval.quoteId === scope.quoteId || approval.customerId === scope.customerId);
}

/**
 * SCRUM-968 A1 for the opening void: it deletes the opening deposit rows, which are inputs of a handed-over cash deal's approved
 * terms, so every customer deposit of the opening is locked like any other door that changes them.
 */
export async function assertOpeningAllocationsNotLocked(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  allocations: Doc<"openingBalanceDrafts">["allocations"]
): Promise<void> {
  const customerIds = new Set<Id<"customers">>();
  for (const row of allocations ?? []) if (row.kind === "CUSTOMER_DEPOSIT") customerIds.add(row.customerId);
  if (customerIds.size === 0) return;
  await refuseWhenLive(ctx, orgId, (approval) => customerIds.has(approval.customerId));
}

async function refuseWhenLive(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  inScope: (approval: Doc<"cashSaleBalanceApprovals">) => boolean
): Promise<void> {
  if ((await liveHandedOverApprovals(ctx, orgId, inScope)).length > 0) refuseCashBalanceApproval("CASH_TERMS_LOCKED_AFTER_HANDOVER");
}

/**
 * SCRUM-968 round 6: whether ANOTHER sale's live, handed-over approval has the customer's opening deposits among its approved terms
 * (`openingDepositMinor > 0`). The selection of opening deposits asks this so a second sale of the same customer cannot consume
 * the deposit and turn the approved deal's terms (TERMS_CHANGED), which would strand the car that already left. `exceptQuoteId`
 * is the asking sale's own quote: the approved deal itself still takes what it was approved with. Same read and bound as the lock.
 */
export async function otherLiveApprovalHoldsOpeningDeposits(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  customerId: Id<"customers">,
  exceptQuoteId: Id<"quotes"> | undefined
): Promise<boolean> {
  const holding = await liveHandedOverApprovals(ctx, orgId, (approval) =>
    approval.customerId === customerId && approval.openingDepositMinor > 0 && approval.quoteId !== exceptQuoteId);
  return holding.length > 0;
}

/** The live (APPROVED, not consumed) approvals in scope whose deal has handed the car over and is not cancelled. */
async function liveHandedOverApprovals(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  inScope: (approval: Doc<"cashSaleBalanceApprovals">) => boolean
): Promise<Doc<"cashSaleBalanceApprovals">[]> {
  // Driven from the live approvals, never from the application history: an index keyed by quote or customer is ordered by creation
  // time, so a bounded prefix of it can never prove that a later application holds no live approval (Convex indexes: the last key
  // is creation time). The live approvals are few and bounded by their own status; one more than the bound is a refusal.
  // The read is keyed by the organisation, so another organisation's approval is never seen.
  const live = await ctx.db
    .query("cashSaleBalanceApprovals")
    .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "APPROVED"))
    .take(MAX_LIVE_APPROVALS + 1);
  if (live.length > MAX_LIVE_APPROVALS) refuseCashBalanceApproval("CASH_TERMS_LOCKED_AFTER_HANDOVER");
  const handedOver: Doc<"cashSaleBalanceApprovals">[] = [];
  for (const approval of live) {
    if (!inScope(approval)) continue;
    const app = await ctx.db.get(approval.applicationId);
    // A cancelled deal keeps its handover stamp (the car did leave) but is no longer going to finalize, so nothing is left to
    // protect: its deposit and the customer's other deposits must be free again (defence in depth behind the cancel ending the row).
    if (app === null || app.orgId !== orgId || app.vehicleHandoverAt === undefined || app.status === "CANCELLED") continue;
    handedOver.push(approval);
  }
  return handedOver;
}