import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import { resolveOpeningSettlementBasis } from "../utils/openingSettlementBasis";
import {
  claimCorrectionEvents, claimCorrectionInForce, CLAIM_CORRECTION_READ_BOUND,
} from "../utils/openingSupplierClaimCorrectionProof";
import {
  claimCorrectionLegs, openingClaimCorrectionKey, openingClaimCorrectionVersion, parseOpeningClaimCorrectionPayload,
  OPENING_CLAIM_CORRECTION_SOURCE, type OpeningClaimCorrectionPayload,
} from "../utils/openingSupplierClaimCorrectionPayload";
import { checkPostingAllowed } from "../utils/postingPeriod";
import { openingClaimItemFor } from "../utils/scrum1019OpeningClaimInspection";
import { loadPreSystemBasis } from "./preSystemRecognition";
import type { LineSpec, RuleResult } from "./postingRules";

/**
 * SCRUM-1019: the opening supplier-claim correction event. PERMANENT: the event type, its rule, its readers' proof and the
 * reversal refusal stay after the one-time registry and doors are deleted. Design record:
 * docs/adr/2026-11-30-opening-supplier-claim-correction.md.
 *
 * What an event of this type can be is fixed here, not by its caller: Dr Retained Earnings (the retained part), Opening
 * Balance Suspense on its stated side (the suspense part), Cr the control account of the claim row's own opening allocation
 * (resolved through the opening basis, never named). The engine hook proves the rest against the stored row, which the one-time door has
 * already changed, so no caller can post this event without the row change.
 */
export { OPENING_CLAIM_CORRECTION_EVENT, OPENING_CLAIM_CORRECTION_SOURCE } from "../utils/openingSupplierClaimCorrectionPayload";

const unverified = () => new ConvexError("The claim correction could not be verified.");

/**
 * The journal an event of this type posts. Pure. Dr Retained Earnings (the retained part), Opening Balance Suspense on its
 * stated side, Cr the row's own control account by the reduction; an undo is the exact mirror (each leg swaps its sides).
 */
export function ruleOpeningClaimCorrection(value: unknown): RuleResult {
  const payload = parseOpeningClaimCorrectionPayload(value);
  if (!payload) throw unverified();
  const apply = payload.direction === "apply";
  const word = apply ? "corrected" : "correction undone";
  const lines: LineSpec[] = claimCorrectionLegs(payload, payload.direction).map((leg): LineSpec => {
    const amounts = { debitMinor: leg.debitMinor, creditMinor: leg.creditMinor };
    if (leg.kind === "RETAINED") return { accountSystemKey: SYSTEM_KEYS.RETAINED_EARNINGS, ...amounts, description: `Opening claim ${word}: carried profit` };
    if (leg.kind === "SUSPENSE") return { accountSystemKey: SYSTEM_KEYS.OPENING_SUSPENSE, ...amounts, description: `Opening claim ${word}: unexplained difference` };
    return { openingSource: { draftId: payload.openingDraftId, rowKey: payload.openingRowKey }, ...amounts, description: `Opening supplier claim ${word}` };
  });
  return { lines, memo: apply ? `Opening supplier claim correction ${payload.itemId}` : `Opening supplier claim correction ${payload.itemId} undone`, category: "ADJUSTMENT" };
}
/** The margin a PENDING pre-system request would recognise, which the retained part must not take from. */
async function pendingRecognitionMarginMinor(ctx: MutationCtx, orgId: Id<"organizations">): Promise<number | null> {
  const pending = await ctx.db.query("openingPreSystemRecognitions")
    .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "PENDING")).take(CLAIM_CORRECTION_READ_BOUND + 1);
  if (pending.length > CLAIM_CORRECTION_READ_BOUND) return null;
  return pending.reduce((sum, row) => sum + (row.netResultMinor ?? (row.salesMinor ?? 0) - (row.costMinor ?? 0)), 0);
}

/**
 * Engine-side proof, called from `postAccountingEvent` for this event type only, after the replay check. The envelope
 * (source, version, key, source id) is checked first; the item is proved against the reviewed registry; the posting is
 * proved against the stored row, which must ALREADY hold the corrected amount (apply) or the allocation (undo).
 */
export async function requireOpeningClaimCorrectionPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const payload: OpeningClaimCorrectionPayload | null = parseOpeningClaimCorrectionPayload(command.payload);
  if (!payload || command.sourceType !== OPENING_CLAIM_CORRECTION_SOURCE) throw unverified();
  if (command.eventVersion !== openingClaimCorrectionVersion(payload.direction) ||
      command.idempotencyKey !== openingClaimCorrectionKey(payload.recoveryId, payload.direction) ||
      command.sourceId !== payload.recoveryId) throw unverified();
  // The reviewed registry names the item; once the one-time module is removed this refuses every posting.
  if (openingClaimItemFor(command.orgId, payload) === null) throw unverified();

  const recoveryId = ctx.db.normalizeId("supplierCostRecoveries", payload.recoveryId);
  const draftId = ctx.db.normalizeId("openingBalanceDrafts", payload.openingDraftId);
  const row = recoveryId === null ? null : await ctx.db.get(recoveryId);
  if (!row || draftId === null || row.orgId !== command.orgId || row.origin !== "OPENING" || row.purpose !== "CLAIM" ||
      row.openingBalanceDraftId !== draftId || row.openingRowKey !== payload.openingRowKey) throw unverified();
  const basis = await resolveOpeningSettlementBasis(ctx, command.orgId, { draftId, rowKey: payload.openingRowKey }, "SUPPLIER_RECOVERABLE");
  if (basis.kind !== "AVAILABLE" || basis.allocation.kind !== "SUPPLIER_RECOVERABLE" || basis.allocation.purpose !== "CLAIM" ||
      basis.result.kind !== "SUPPLIER_RECOVERABLE" || basis.result.recoveryId !== row._id) throw unverified();
  // The correction is dated at the opening date exactly, in the opening's own currency, in an open period.
  if (command.accountingDate !== basis.asOfDate || basis.currency.toUpperCase() !== command.currency.toUpperCase() ||
      row.currency.toUpperCase() !== command.currency.toUpperCase() || payload.reductionMinor >= basis.amountMinor) throw unverified();
  if (!(await checkPostingAllowed(ctx, command.orgId, basis.asOfDate)).ok) throw unverified();
  if (!Number.isSafeInteger(row.amountRecoveredMinor) || row.amountRecoveredMinor < 0) throw unverified();

  if (payload.direction === "apply") {
    // Nothing of this type exists for the row in any version or status, the row ALREADY holds the corrected amount and what
    // is recovered fits under it (receipts already taken do not block, receipts above the corrected amount do).
    if ((await claimCorrectionEvents(ctx, command.orgId, payload.recoveryId)).length !== 0) throw unverified();
    if (row.amountDueMinor !== basis.amountMinor - payload.reductionMinor || row.amountRecoveredMinor > row.amountDueMinor) throw unverified();
    // The retained part may not exceed what can still be recognised: the opening's credit to Retained Earnings, less what
    // is recognised, undoing, requested and corrected before.
    const loaded = await loadPreSystemBasis(ctx, command.orgId);
    const pendingMargin = await pendingRecognitionMarginMinor(ctx, command.orgId);
    if (!loaded.ok || pendingMargin === null || loaded.basis.draft._id !== draftId ||
        payload.retainedEarningsMinor > loaded.basis.remainingCeilingMinor - pendingMargin) throw unverified();
    return;
  }
  // Undo: the apply is proven and in force with the same figures, and the row ALREADY holds its allocation again.
  const inForce = await claimCorrectionInForce(ctx, command.orgId, row, { basis });
  if (inForce === null || inForce.reductionMinor !== payload.reductionMinor || inForce.retainedEarningsMinor !== payload.retainedEarningsMinor ||
      inForce.suspenseMinor !== payload.suspenseMinor || inForce.suspenseSide !== payload.suspenseSide ||
      row.amountDueMinor !== basis.amountMinor) throw unverified();
}
