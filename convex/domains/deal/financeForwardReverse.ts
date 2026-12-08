import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { requireOwnedRow } from "../../utils/tenancy";
import { hookFinanceCompanyForwardReversed } from "../../accounting/workflowHooks";
import {
  FORWARD_VERSIONS_ONLY,
  deriveForwardState,
  forwardReversalKey,
  type ForwardProof,
} from "../../utils/financeCompanyForward";
import { SET_OFF_PAYMENT_METHOD, isSetOffMethod, setOffPaymentKey } from "../../utils/financeSetOffKeys";
import { refuseSetOff } from "../../utils/financeSetOffMessages";
import { MAX_RECEIVABLE_ALLOCATIONS } from "../../utils/financeSetOffRead";
import { auditLog } from "../../utils/financialAuditWriter";
import { reverseAllocation } from "../../utils/subledgerAllocations";

/** No sale has been created for the deal, so no plan fields are frozen on it. */
export const isUnfinalized = (app: Doc<"financeApplications">): boolean =>
  app.finalizedSaleId === undefined && app.status !== "CLOSED";

export async function loadForwardRow(
  ctx: MutationCtx,
  app: Doc<"financeApplications">,
  forwardId: Id<"financeCompanyForwards">
): Promise<Doc<"financeCompanyForwards">> {
  const row = await requireOwnedRow(ctx, app.orgId, "financeCompanyForwards", forwardId, "Forward record not found in this organization.");
  if (row.applicationId !== app._id) {
    throw new ConvexError("That payment record belongs to a different deal. Nothing has been changed.");
  }
  return row;
}

export function findOnBooks(proof: ForwardProof, forwardId: Id<"financeCompanyForwards">) {
  return proof.versions.find((version) => version.forwardId === forwardId);
}

/**
 * D7. The set-off half of a VOID, run inside the same mutation as the journal reversal. The reversal must be
 * PROVEN posted now (the version reads back REVERSED, i.e. a linked, POSTED reversal event): a deferred or
 * queued reversal (no open period) would leave the allocation reversed and the books not, so it throws and the
 * whole mutation, queue row included, rolls back. Only then is the allocation reversed, the payment voided and
 * `reversedAt` stamped.
 */
type SetOffShape = { payment: Doc<"canonicalPayments">; active: Doc<"paymentAllocations">[] };

/**
 * The payment and allocations a VOID would reverse must be exactly the set-off's own: the versioned payment, settled,
 * for this amount, allocated in full. Read BEFORE any write, so a shape that is not provable is refused with the named
 * code and nothing is attempted (never a plain sentence from a later helper).
 */
async function proveSetOffShape(
  ctx: MutationCtx,
  app: Doc<"financeApplications">,
  row: Doc<"financeCompanyForwards">
): Promise<SetOffShape> {
  const payment = await ctx.db
    .query("canonicalPayments")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", app.orgId).eq("idempotencyKey", setOffPaymentKey(app._id, row.version)))
    .unique();
  if (payment === null || payment.method !== SET_OFF_PAYMENT_METHOD || payment.status !== "SETTLED" || payment.amountMinor !== row.amountMinor) {
    refuseSetOff("FORWARD_SET_OFF_REVERSAL_UNPROVEN");
  }
  const read = await ctx.db
    .query("paymentAllocations")
    .withIndex("by_payment", (q) => q.eq("paymentId", payment._id))
    .take(MAX_RECEIVABLE_ALLOCATIONS + 1);
  const active = read.filter((allocation) => allocation.status === "ACTIVE");
  if (read.length > MAX_RECEIVABLE_ALLOCATIONS || active.length === 0 || active.reduce((sum, allocation) => sum + allocation.amountMinor, 0) !== row.amountMinor) {
    refuseSetOff("FORWARD_SET_OFF_REVERSAL_UNPROVEN");
  }
  return { payment, active };
}

async function settleSetOffVoid(
  ctx: MutationCtx,
  args: { app: Doc<"financeApplications">; row: Doc<"financeCompanyForwards">; shape: SetOffShape; actorId: Id<"users">; now: number }
): Promise<void> {
  const { app, row, shape, actorId, now } = args;
  const { payment, active } = shape;
  const proof = await deriveForwardState(ctx, app);
  if (findOnBooks(proof, row._id)?.state !== "REVERSED") refuseSetOff("FORWARD_SET_OFF_REVERSAL_UNPROVEN");
  for (const allocation of active) {
    await reverseAllocation(ctx, { orgId: app.orgId, allocationId: allocation._id, actorId });
  }
  // Every allocation of this payment was reversed above and the shape proof bound it to the set-off, so the void is the status flip alone.
  await ctx.db.patch(payment._id, { status: "VOIDED" });
  await ctx.db.patch(row._id, { reversedAt: now });
  await auditLog(ctx, {
    orgId: app.orgId,
    actorId,
    actionType: "VOID_FINANCE_FORWARD_SET_OFF",
    resourceType: "financeApplications",
    resourceId: app._id,
    description: "The set-off of the payment to the finance company was taken back",
    after: { forwardId: row._id, version: row.version, paymentId: payment._id, amountMinor: row.amountMinor, reason: row.reverseReason },
  });
}

/** Also the forward-return step of a deal unwind (SCRUM-693, `dealUnwind.ts`). */
export async function reverseForward(
  ctx: MutationCtx,
  args: {
    orgId: Id<"organizations">;
    applicationId: Id<"financeApplications">;
    forwardId: Id<"financeCompanyForwards">;
    reason: string;
    kind: "VOID" | "RETURNED";
    actorId: Id<"users">;
  },
  app: Doc<"financeApplications">
): Promise<Id<"financeCompanyForwards">> {
  const row = await loadForwardRow(ctx, app, args.forwardId);
  if (row.reversalRequestedAt !== undefined) {
    throw new ConvexError("This payment is already being taken back. Nothing has been changed.");
  }
  const setOff = isSetOffMethod(row.method);
  // A set-off is not money the finance company paid, so it is never "returned" - whatever state it is in.
  if (setOff && args.kind === "RETURNED") refuseSetOff("FORWARD_SET_OFF_NOT_RETURNABLE");
  // A deal not finalized yet has no frozen plan: list its versions without judging them against one.
  const proof = await deriveForwardState(ctx, app, isUnfinalized(app) ? FORWARD_VERSIONS_ONLY : undefined);
  const version = findOnBooks(proof, row._id);
  const allowed = args.kind === "RETURNED" || setOff ? ["ON_BOOKS"] : ["ON_BOOKS", "POSTING_PENDING", "POSTING_FAILED"];
  if (setOff && (version === undefined || !allowed.includes(version.state))) refuseSetOff("FORWARD_SET_OFF_REVERSAL_UNPROVEN");
  if (version === undefined || !allowed.includes(version.state)) {
    throw new ConvexError(
      args.kind === "RETURNED"
        ? "Only a payment that is on the books can be reported as returned by the finance company. An accountant reviews the deal."
        : "Only a payment that is recorded and not yet reversed can be taken back. An accountant reviews the deal."
    );
  }
  const shape = setOff ? await proveSetOffShape(ctx, app, row) : undefined;
  const now = Date.now();
  await ctx.db.patch(row._id, {
    reversalRequestedAt: now,
    reversalIdempotencyKey: forwardReversalKey(app._id, row.version),
    reversalKind: args.kind,
    reverseReason: args.reason,
    reversalActorId: args.actorId,
  });
  const outcome = await hookFinanceCompanyForwardReversed(ctx, {
    orgId: args.orgId,
    applicationId: app._id,
    forwardId: row._id,
    version: row.version,
    method: row.method,
    reason: args.reason,
    actorId: args.actorId,
    // A late reversal posts on the first open day; the actual date stays on the row.
    reversalDate: now,
  });
  if (shape !== undefined) {
    await settleSetOffVoid(ctx, { app, row: { ...row, reverseReason: args.reason }, shape, actorId: args.actorId, now });
    return row._id;
  }
  if (outcome === "REVERSED" || outcome === "NOT_POSTED") {
    await ctx.db.patch(row._id, { reversedAt: now });
  }
  return row._id;
}
