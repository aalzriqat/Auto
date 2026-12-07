import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import { toMinorUnits } from "../utils/money";
import {
  OPENING_PAYABLE_INCREASE_SOURCE, OPENING_PAYABLE_INCREASE_VERSION, openingPayableIncreaseKey, parseOpeningPayableIncreasePayload,
  type OpeningPayableIncreasePayload,
} from "../utils/openingPayableIncreasePayload";
import { payableIncreaseEvents } from "../utils/openingPayableIncreaseProof";
import { resolveOpeningSettlementBasis } from "../utils/openingSettlementBasis";
import { checkPostingAllowed } from "../utils/postingPeriod";
import { payableIncreaseItemFor } from "../utils/scrum1083PayableIncreaseItem";
import { SCRUM1083_CURRENCY } from "../utils/scrum1083Targets";
import type { LineSpec, RuleResult } from "./postingRules";

/**
 * SCRUM-1083: the opening-payable increase event. PERMANENT: the event type, its rule, the engine proof, the proof reader
 * (utils/openingPayableIncreaseProof.ts) and the reversal refusal stay after the one-time item and door are deleted.
 * Design record: docs/adr/2026-12-02-scrum1083-november-2026-close.md.
 *
 * What an event of this type can be is fixed here, not by its caller: Dr Retained Earnings, Cr the control account of the
 * payable row's own opening allocation (resolved through the opening basis, never named), by the increase. The engine hook
 * proves the rest against the stored row, which the one-time door has already raised, so no caller can post this event
 * without the row change.
 */
export { OPENING_PAYABLE_INCREASE_EVENT, OPENING_PAYABLE_INCREASE_SOURCE } from "../utils/openingPayableIncreasePayload";

const unverified = () => new ConvexError("The opening payable increase could not be verified.");

/** The journal an event of this type posts. Pure. */
export function ruleOpeningPayableIncrease(value: unknown): RuleResult {
  const payload = parseOpeningPayableIncreasePayload(value);
  if (!payload) throw unverified();
  const lines: LineSpec[] = [
    { accountSystemKey: SYSTEM_KEYS.RETAINED_EARNINGS, debitMinor: payload.increaseMinor, creditMinor: 0, description: "Opening supplier payable increased (owner-approved share)" },
    { openingSource: { draftId: payload.openingDraftId, rowKey: payload.openingRowKey }, debitMinor: 0, creditMinor: payload.increaseMinor, description: "Opening supplier payable increased (owner-approved share)" },
  ];
  return { lines, memo: `Opening supplier payable increase ${payload.itemId}`, category: "ADJUSTMENT" };
}

/**
 * Engine-side proof, called from `postAccountingEvent` for this event type only, after the replay check. The envelope
 * (source, version, key, source id) is checked first; the item is proved against the reviewed one-time item; the posting
 * is proved against the stored row, which must ALREADY hold the raised amount.
 */
export async function requireOpeningPayableIncreasePosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const payload: OpeningPayableIncreasePayload | null = parseOpeningPayableIncreasePayload(command.payload);
  if (!payload || command.sourceType !== OPENING_PAYABLE_INCREASE_SOURCE) throw unverified();
  if (command.eventVersion !== OPENING_PAYABLE_INCREASE_VERSION || command.idempotencyKey !== openingPayableIncreaseKey(payload.payableId) ||
      command.sourceId !== payload.payableId) throw unverified();
  // The reviewed item names the increase; once the one-time module is removed this refuses every posting.
  const item = payableIncreaseItemFor(command.orgId, payload);
  if (item === null || command.accountingDate !== item.accountingDate || command.currency.toUpperCase() !== SCRUM1083_CURRENCY) throw unverified();

  const payableId = ctx.db.normalizeId("vehicleSupplierPayables", payload.payableId);
  const draftId = ctx.db.normalizeId("openingBalanceDrafts", payload.openingDraftId);
  const row = payableId === null ? null : await ctx.db.get(payableId);
  if (!row || draftId === null || row.orgId !== command.orgId || row.origin !== "OPENING" || row.openingKind !== "SUPPLIER_PAYABLE" ||
      row.openingBalanceDraftId !== draftId || row.openingRowKey !== payload.openingRowKey) throw unverified();
  const basis = await resolveOpeningSettlementBasis(ctx, command.orgId, { draftId, rowKey: payload.openingRowKey }, "SUPPLIER_PAYABLE");
  if (basis.kind !== "AVAILABLE" || basis.allocation.kind !== "SUPPLIER_PAYABLE" || basis.result.kind !== "SUPPLIER_PAYABLE" ||
      basis.result.payableId !== row._id || basis.amountMinor !== item.baseAmountMinor) throw unverified();
  if (basis.currency.toUpperCase() !== command.currency.toUpperCase() || row.currency.toUpperCase() !== command.currency.toUpperCase() ||
      command.accountingDate < basis.asOfDate) throw unverified();
  if (!(await checkPostingAllowed(ctx, command.orgId, command.accountingDate)).ok) throw unverified();
  // Nothing of this type exists for the row, and the row ALREADY holds the raised amount (patched by the door before this post).
  if ((await payableIncreaseEvents(ctx, command.orgId, payload.payableId)).length !== 0) throw unverified();
  if (toMinorUnits(row.amountDue, row.currency) !== basis.amountMinor + payload.increaseMinor ||
      toMinorUnits(row.amountPaid ?? 0, row.currency) > toMinorUnits(row.amountDue, row.currency)) throw unverified();
}
