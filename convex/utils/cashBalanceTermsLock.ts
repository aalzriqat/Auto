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

/** One customer holds a handful of live approvals at most; one more than this is read as an anomaly and refuses. */
const MAX_CUSTOMER_LIVE_APPROVALS = 50;

export type CustomerLiveApprovals =
  /** The asking sale holds its own live approval: its terms are that approval's, and no other row is read. */
  | { kind: "OWN"; approval: Doc<"cashSaleBalanceApprovals"> }
  /** Two live approvals for the asking sale's own quote: the invariant broke elsewhere, so none is honoured. */
  | { kind: "AMBIGUOUS" }
  /** The asking sale has none: these are the customer's other live approvals (handed over or not, not cancelled). */
  | { kind: "OTHERS"; approvals: Doc<"cashSaleBalanceApprovals">[] };

/**
 * SCRUM-968 round 8: the live (APPROVED) approvals one customer holds, for the selection of opening deposits. An approval owns the
 * opening rows its terms counted, so the selection needs to know whether the asking sale has its own (it takes exactly those) or
 * not (it must leave every row another live approval holds). Customer-scoped on purpose: it reads this customer's APPROVED rows
 * through `by_org_customer_status_quote` and nothing else in the organisation, so unrelated approvals can never change what a sale
 * sees; the sale's own approval is one equality read on its quote, and then nothing else is read. One more than the per-customer
 * bound refuses (fail closed). Same fail-closed refusal and cancelled-deal rule as the org-wide lock above.
 */
export async function liveApprovalsOfCustomer(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  customerId: Id<"customers">,
  askingQuoteId: Id<"quotes"> | undefined
): Promise<CustomerLiveApprovals> {
  if (askingQuoteId !== undefined) {
    const own = await ctx.db
      .query("cashSaleBalanceApprovals")
      .withIndex("by_org_customer_status_quote", (q) =>
        q.eq("orgId", orgId).eq("customerId", customerId).eq("status", "APPROVED").eq("quoteId", askingQuoteId))
      .take(2);
    if (own.length > 1) return { kind: "AMBIGUOUS" };
    if (own.length === 1) return { kind: "OWN", approval: own[0] };
  }
  const live = await ctx.db
    .query("cashSaleBalanceApprovals")
    .withIndex("by_org_customer_status_quote", (q) => q.eq("orgId", orgId).eq("customerId", customerId).eq("status", "APPROVED"))
    .take(MAX_CUSTOMER_LIVE_APPROVALS + 1);
  if (live.length > MAX_CUSTOMER_LIVE_APPROVALS) refuseCashBalanceApproval("CASH_TERMS_LOCKED_AFTER_HANDOVER");
  const approvals: Doc<"cashSaleBalanceApprovals">[] = [];
  for (const approval of live) {
    if (await isStillGoingToFinalize(ctx, orgId, approval, false)) approvals.push(approval);
  }
  return { kind: "OTHERS", approvals };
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
    if (await isStillGoingToFinalize(ctx, orgId, approval, true)) handedOver.push(approval);
  }
  return handedOver;
}

async function isStillGoingToFinalize(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
  approval: Doc<"cashSaleBalanceApprovals">,
  requireHandover: boolean
): Promise<boolean> {
  const app = await ctx.db.get(approval.applicationId);
  // A cancelled deal keeps its handover stamp (the car did leave) but is no longer going to finalize, so nothing is left to
  // protect: its deposit and the customer's other deposits must be free again (defence in depth behind the cancel ending the row).
  if (app === null || app.orgId !== orgId || app.status === "CANCELLED") return false;
  return !requireHandover || app.vehicleHandoverAt !== undefined;
}
