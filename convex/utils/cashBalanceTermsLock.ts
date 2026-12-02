import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { findApprovedApproval } from "./cashBalanceApproval";
import { refuseCashBalanceApproval } from "./cashBalanceApprovalMessages";
import { inTurn } from "./transactionReadHeadroom";

/** Bound on the applications one quote or customer can hold; more than this cannot be judged, so it is not scanned further. */
const MAX_SCOPE_APPLICATIONS = 50;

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
  const applications: Doc<"financeApplications">[] = [];
  if (scope.applicationId !== undefined) {
    const app = await ctx.db.get(scope.applicationId);
    if (app !== null) applications.push(app);
  }
  const quoteId = scope.quoteId;
  if (quoteId !== undefined) {
    applications.push(
      ...(await ctx.db
        .query("financeApplications")
        .withIndex("by_org_quote", (q) => q.eq("orgId", orgId).eq("quoteId", quoteId))
        .take(MAX_SCOPE_APPLICATIONS))
    );
  }
  const customerId = scope.customerId;
  if (customerId !== undefined) {
    applications.push(
      ...(await ctx.db
        .query("financeApplications")
        .withIndex("by_customer", (q) => q.eq("customerId", customerId))
        .take(MAX_SCOPE_APPLICATIONS))
    );
  }
  await refuseWhenLive(ctx, orgId, applications);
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
  await inTurn([...customerIds], (customerId) => assertCashBalanceTermsNotLocked(ctx, orgId, { customerId }));
}

async function refuseWhenLive(ctx: QueryCtx, orgId: Id<"organizations">, applications: Doc<"financeApplications">[]): Promise<void> {
  for (const app of applications) {
    // by_customer is not org-keyed; the tenant boundary is findApprovedApproval's org key (an application of another
    // organisation has no APPROVED row under this orgId). Pinned by the cross-organisation test, and mutant-proven: an
    // extra explicit org comparison here is unobservable, so none is written.
    // A cancelled deal keeps its handover stamp (the car did leave) but is no longer going to finalize, so nothing is left to
    // protect: its deposit and the customer's other deposits must be free again (defence in depth behind the cancel ending the row).
    if (app.vehicleHandoverAt === undefined || app.status === "CANCELLED") continue;
    const live = await findApprovedApproval(ctx, orgId, app._id);
    if (live.kind !== "NONE") refuseCashBalanceApproval("CASH_TERMS_LOCKED_AFTER_HANDOVER");
  }
}
