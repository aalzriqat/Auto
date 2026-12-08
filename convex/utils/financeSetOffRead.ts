import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { DEAL_UNWIND_MESSAGES } from "./dealUnwindMessages";
import { AppErrorCode, throwAppError } from "./errors";
import {
  FORWARD_BLOCKS_CANCEL,
  deriveForwardState,
  type ForwardProof,
  type ForwardVersionProof,
} from "./financeCompanyForward";
import { PERMISSIONS } from "./permissions";
import { SET_OFF_PAYMENT_METHOD, isSetOffMethod, setOffPaymentKey } from "./financeSetOffKeys";

/**
 * SCRUM-1068: read-only proofs about a finance-company forward that was settled by SET-OFF.
 * Every consumer (the receipt authority, the cockpit, the unwind guard, the approval and the VOID)
 * asks THESE functions, so none of them can disagree about what a set-off is.
 */

/** What the request, approve and cancel doors require; the cockpit read follows them (the owner role is exempt, as in requireTenantAuth). */
export const NEEDS_SET_OFF_PERMS = [PERMISSIONS.CONFIRM_FINANCE_DISBURSEMENT, PERMISSIONS.VIEW_FINANCE];

/** The most allocations one finance receivable may carry before the set-off shape is "cannot tell". */
export const MAX_RECEIVABLE_ALLOCATIONS = 50;

/** The set-off version that is on the books or unsettled (a REVERSED version is gone). */
export function liveSetOffVersion(proof: ForwardProof): ForwardVersionProof | undefined {
  return proof.versions.find((version) => isSetOffMethod(version.method) && FORWARD_BLOCKS_CANCEL.has(version.state));
}

/** The set-off version that is settled on the books right now. */
export function onBooksSetOffVersion(proof: ForwardProof): ForwardVersionProof | undefined {
  return proof.versions.find((version) => isSetOffMethod(version.method) && version.state === "ON_BOOKS");
}

/**
 * What the finance company still has to remit, from the proof alone: G less the set-off on the books, or G
 * without one. The receipt door re-proves the allocations before it accepts anything; this is the figure the
 * screen shows.
 */
export function receiptDueFromProof(recognisedMinor: number, proof: ForwardProof): number {
  const setOff = onBooksSetOffVersion(proof);
  return setOff === undefined ? recognisedMinor : recognisedMinor - setOff.amountMinor;
}

export interface SetOffShape {
  paymentId: Id<"canonicalPayments">;
  allocationIds: Id<"paymentAllocations">[];
  amountMinor: number;
}

/**
 * The exact shape a set-off leaves on the finance receivable: every active allocation belongs to ONE payment
 * whose key is this version's, method FINANCE_SET_OFF, SETTLED and inbound, and what it allocated equals the
 * version amount, which equals the forward due. Anything else is `null`: the receipt and the VOID refuse
 * rather than guess.
 */
export async function readSetOffShape(
  ctx: QueryCtx,
  app: Pick<Doc<"financeApplications">, "_id" | "orgId" | "financeCompanyForwardDueMinor">,
  receivable: Doc<"receivableDocuments">,
  version: Pick<ForwardVersionProof, "version" | "amountMinor">
): Promise<SetOffShape | null> {
  const active = (
    await ctx.db
      .query("paymentAllocations")
      .withIndex("by_receivable", (q) => q.eq("receivableDocumentId", receivable._id))
      .take(MAX_RECEIVABLE_ALLOCATIONS + 1)
  ).filter((allocation) => allocation.status === "ACTIVE");
  if (active.length === 0 || active.length > MAX_RECEIVABLE_ALLOCATIONS) return null;
  const paymentId = active[0].paymentId;
  if (active.some((allocation) => allocation.paymentId !== paymentId)) return null;
  const payment = await ctx.db.get(paymentId);
  if (
    payment === null ||
    payment.orgId !== app.orgId ||
    payment.idempotencyKey !== setOffPaymentKey(app._id, version.version) ||
    payment.method !== SET_OFF_PAYMENT_METHOD ||
    payment.status !== "SETTLED" ||
    payment.direction !== "IN"
  ) {
    return null;
  }
  const allocatedMinor = active.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
  if (
    allocatedMinor !== version.amountMinor ||
    allocatedMinor !== payment.amountMinor ||
    allocatedMinor !== app.financeCompanyForwardDueMinor
  ) {
    return null;
  }
  return { paymentId, allocationIds: active.map((allocation) => allocation._id), amountMinor: allocatedMinor };
}

/**
 * D8: a deal whose payment to the finance company was settled by set-off cannot be unwound yet (the unwind
 * would have to VOID the set-off first - SCRUM-1118). Shared by `startDealUnwind` and `unwindStatus.canStart`.
 */
export async function assertNoLiveSetOff(ctx: QueryCtx, app: Doc<"financeApplications">): Promise<void> {
  const proof = await deriveForwardState(ctx, app);
  if (liveSetOffVersion(proof) !== undefined) {
    throwAppError(AppErrorCode.DEAL_UNWIND_SET_OFF_UNSUPPORTED, DEAL_UNWIND_MESSAGES.DEAL_UNWIND_SET_OFF_UNSUPPORTED);
  }
}
