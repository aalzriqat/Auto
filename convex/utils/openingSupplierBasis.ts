import { openingDatabase, type OpeningReadCtx } from "./openingSourceIdentity";
import { toMinorUnits } from "./money";
import { ConvexError } from "convex/values";
import { openingVerificationSource } from "./openingSourceIdentity";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  requireOpeningSettlementBasis,
  type OpeningSettlementReader,
} from "./openingSettlementBasis";
import { verifiedClaimReduction } from "./openingSupplierClaimCorrectionProof";
import { payableIncreaseInForce } from "./openingPayableIncreaseProof";
const refuse = () =>
  new ConvexError(
    "The opening obligation cannot be verified. Ask finance to review it before settlement.",
  );
type Ctx = OpeningReadCtx | MutationCtx;
/** The result rows of every POSTED opening draft; refuses when there are too many to read in full. */
async function postedOpeningResults(ctx: Ctx, orgId: Id<"organizations">) {
  const source = openingVerificationSource(ctx, orgId);
  const drafts = source ? (await source).headers : await openingDatabase(ctx)
    .query("openingBalanceDrafts")
    .withIndex("by_org_status", (q) =>
      q.eq("orgId", orgId).eq("status", "POSTED"),
    )
    .take(101);
  if (drafts.length > 100) throw refuse();
  return drafts.flatMap((draft) => draft.allocationResults ?? []);
}
/**
 * Every recovery id that a POSTED opening draft claims as its own result, with how many times, from
 * one read of the drafts. A caller that checks many native recoveries uses this instead of a draft
 * scan per row (parentReference); a native recovery that appears here, or appears twice, is a
 * contradiction. Throws the same refusal as parentReference when the drafts cannot be read in full.
 */
export async function openingRecoveryReferenceCounts(
  ctx: Ctx,
  orgId: Id<"organizations">,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const row of await postedOpeningResults(ctx, orgId)) {
    if ("recoveryId" in row) counts.set(row.recoveryId, (counts.get(row.recoveryId) ?? 0) + 1);
  }
  return counts;
}
async function parentReference(
  ctx: Ctx,
  orgId: Id<"organizations">,
  id: string,
  family: "recovery" | "payable",
) {
  const references = (await postedOpeningResults(ctx, orgId))
    .filter((row) =>
      family === "recovery"
        ? "recoveryId" in row && row.recoveryId === id
        : "payableId" in row && row.payableId === id,
    );
  if (references.length > 1) throw refuse();
  return references[0];
}
export async function openingRecoveryBasis(
  ctx: Ctx,
  orgId: Id<"organizations">,
  row: Doc<"supplierCostRecoveries">,
  reader?: OpeningSettlementReader,
) {
  const reference = await parentReference(ctx, orgId, row._id, "recovery");
  if (row.origin !== "OPENING") {
    if (reference) throw refuse();
    return null;
  }
  if (
    !Number.isSafeInteger(row.amountRecoveredMinor) ||
    row.amountRecoveredMinor < 0 ||
    row.amountRecoveredMinor > row.amountDueMinor ||
    !Number.isSafeInteger(row.receiptSeq) ||
    row.receiptSeq < 0 ||
    row.receiptSeq > 100
  )
    throw refuse();
  const basis = await requireOpeningSettlementBasis(
    ctx,
    orgId,
    { draftId: row.openingBalanceDraftId, rowKey: row.openingRowKey },
    "SUPPLIER_RECOVERABLE",
    reader,
  );
  // SCRUM-1019: a verified claim correction lowers what the row may hold; a proof that fails is unavailable, never zero.
  const reduction = basis.kind === "AVAILABLE" ? await verifiedClaimReduction(ctx, orgId, row, { basis, reader }) : 0;
  if (reduction === null) throw refuse();
  if (
    basis.kind !== "AVAILABLE" ||
    basis.allocation.kind !== "SUPPLIER_RECOVERABLE" ||
    basis.result.kind !== "SUPPLIER_RECOVERABLE" ||
    basis.result.recoveryId !== row._id ||
    row.orgId !== orgId ||
    row.amountDueMinor !== basis.amountMinor - reduction ||
    row.currency !== basis.currency ||
    row.title !== basis.allocation.title.trim() ||
    !sameOpeningSupplier(
      { supplierId: row.supplierId, name: row.sourcedFromName },
      { supplierId: basis.allocation.supplierId, name: basis.allocation.counterpartyName.trim() },
    ) ||
    row.purpose !== basis.allocation.purpose
  )
    throw refuse();
  // The basis carries the EFFECTIVE amount, so every receipt bound reads the corrected figure.
  return reduction === 0 ? basis : { ...basis, amountMinor: basis.amountMinor - reduction };
}
export async function openingPayableBasis(
  ctx: Ctx,
  orgId: Id<"organizations">,
  row: Doc<"vehicleSupplierPayables">,
  reader?: OpeningSettlementReader,
  asOf?: number,
) {
  const reference = await parentReference(ctx, orgId, row._id, "payable");
  if (row.origin !== "OPENING") {
    if (reference) throw refuse();
    return null;
  }
  const basis = await requireOpeningSettlementBasis(
    ctx,
    orgId,
    { draftId: row.openingBalanceDraftId, rowKey: row.openingRowKey },
    row.openingKind,
    reader,
  );
  if (
    basis.kind !== "AVAILABLE" ||
    (basis.allocation.kind !== "SUPPLIER_PAYABLE" &&
      basis.allocation.kind !== "OTHER_PAYABLE") ||
    (basis.result.kind !== "SUPPLIER_PAYABLE" &&
      basis.result.kind !== "OTHER_PAYABLE") ||
    basis.result.payableId !== row._id ||
    row.orgId !== orgId ||
    row.currency !== basis.currency ||
    row.title !== basis.allocation.title.trim() ||
    !sameOpeningSupplier(
      { supplierId: row.supplierId, name: row.sourcedFromName },
      { supplierId: basis.allocation.supplierId, name: basis.allocation.counterpartyName.trim() },
    )
  )
    throw refuse();
  if (
    !Number.isFinite(row.amountDue) ||
    !Number.isFinite(row.amountPaid ?? 0) ||
    row.amountDue <= 0 ||
    (row.amountPaid ?? 0) < 0 ||
    (row.amountPaid ?? 0) > row.amountDue
  )
    throw refuse();
  // SCRUM-1083: a verified increase raises what the row may hold; a proof that fails is unavailable, never zero.
  const increase = await payableIncreaseInForce(ctx, orgId, row, basis);
  if (increase === null) throw refuse();
  const scale = toMinorUnits(row.amountDue, row.currency);
  if (scale !== basis.amountMinor + increase.increaseMinor) throw refuse();
  // The basis carries the EFFECTIVE amount (undated), so every payment bound reads the raised figure; the allocation and the
  // dated increase stay apart for the as-of rebuild, which counts the increase only from its own date.
  // `allocatedMinor`: the allocation plus the increase only from its own date, for an as-of rebuild (asOf given); else the effective amount.
  const counted = asOf === undefined || increase.accountingDate <= asOf ? increase.increaseMinor : 0;
  return { ...basis, baseAmountMinor: basis.amountMinor, amountMinor: basis.amountMinor + increase.increaseMinor, allocatedMinor: basis.amountMinor + counted, increase };
}

/** The one supplier identity rule for opening basis and posting checks.
 * Snapshot-name proof is retained only for replay of pre-identity openings.
 * One-sided identity is a contradiction, never permission to fall back. */
export function sameOpeningSupplier(
  // Posting payloads are untyped records, so both sides compare by strict equality.
  a: { supplierId?: unknown; name: unknown },
  b: { supplierId?: unknown; name: unknown },
): boolean {
  if (a.supplierId !== undefined || b.supplierId !== undefined) {
    return a.supplierId === b.supplierId;
  }
  return a.name === b.name;
}
