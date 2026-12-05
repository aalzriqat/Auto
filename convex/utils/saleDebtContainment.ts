import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { AppErrorCode, throwAppError } from "./errors";
import { CASH_BALANCE_APPROVAL_MESSAGES } from "./cashBalanceApprovalMessages";
import { PAYMENT_LINKS_PILOT_DISABLED } from "../../lib/pilotCapabilities";

/**
 * SCRUM-571 slice 1 (D-18 / D-20): competing-debt containment.
 *
 * Invariant: a sale's customer debt exists only as its canonical sale invoice
 * (receivableDocuments source `sales/<saleId>`). Until the invoice receipt
 * resolver exists, every door that would create, extend, collect against or
 * complete over a legacy `receivables` row carrying a saleId refuses.
 *
 * LEAF MODULE (SCRUM-302): imports only types and `./errors`, so any convex
 * module may import it without creating a cycle.
 */

/**
 * The single switch for the payment-link pilot shutdown (D-20). `create`,
 * staff `markSettled` and the webhook capture path all read this one constant;
 * flipping it to `false` is a code change reviewed on its own, never an env var.
 */
export { PAYMENT_LINKS_PILOT_DISABLED };

/**
 * SCRUM-802 (owner ruling 2026-10-08, «إجراء + منع»): until the invoice receipt
 * resolver (SCRUM-722) exists no door applies a customer's payment to a cash
 * sale's invoice, so the pilot procedure is "record the FULL payment as a
 * deposit, then complete the sale". While this is on, a CASH completion that
 * would leave its invoice outstanding refuses, and an unlinked customer receipt
 * refuses while that customer owes a sale invoice. Reverse by flipping this to
 * `false` when SCRUM-722 ships; a code change reviewed on its own, never an env var.
 */
export const CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED = true as const;

/**
 * SCRUM-802 (owner rulings 2026-10-19): the pilot does not offer a CASH sale that carries tax, dealer fees, a warranty
 * or GAP. A deposit is capped at the quote's `vehiclePrice`, so such an invoice (price plus extras) can never be held
 * in full as a deposit and "pay in full first" cannot be satisfied. While this is on, every CASH completion door refuses
 * such a sale with `CASH_SALE_TAX_FEES_WARRANTY_REFUSED`, after tenant auth and before any write or idempotency record.
 * It is part of the pilot containment above: it takes effect only while `CASH_SALE_FULL_PAYMENT_PILOT_REQUIRED` is on.
 * A post-pilot activation gate: turning it off needs a deposit-cap change, a new certification round and the owner's
 * approval; a code change reviewed on its own, never an env var.
 */
export const CASH_SALE_EXTRAS_PILOT_REFUSED = true as const;

/**
 * SCRUM-968 (owner ruling 2026-12-02, "cash deals must work with no blockers"): while this is on, a cash completion
 * still needs its invoice paid in full by deposits (pay-first, above) and no balance approval is honoured at completion.
 * Turning it OFF lets a cash APPLICATION deal be finalized under an APPROVED, unconsumed balance approval whose terms
 * equal the terms recomputed inside the completing mutation (see docs/adr/2026-12-02-scrum968-cash-deal-approved-balance.md),
 * and lets a cash application register its expected payment before handover. The handover refusal for an unapproved
 * balance is NOT behind this switch: it is containment and ships live. Flip it only together with the receipt doors
 * (a customer must be able to pay the balance) and after the certification round; a code change reviewed on its own,
 * never an env var. SCRUM-968 PR 4 (owner pre-approval 2026-12-02) set it to `false`: the feature ships ON.
 * To roll back set it back to `true`: sales already completed with a balance keep their receivable.
 */
export const CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED = false as const;

/** Reads the switch above; `disabled` is for tests of the pure rule only (see test-utils/pilotSwitchMock.ts). */
export function isCashBalanceApprovalDisabled(disabled: boolean = CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED): boolean {
  return disabled;
}

/** The guard the balance-approval doors call: throws while the switch is on. */
export function assertCashBalanceApprovalAllowed(disabled: boolean = CASH_SALE_APPROVED_BALANCE_PILOT_DISABLED): void {
  if (disabled) throwAppError(AppErrorCode.CASH_BALANCE_APPROVAL_UNAVAILABLE, CASH_BALANCE_APPROVAL_MESSAGES.CASH_BALANCE_APPROVAL_UNAVAILABLE);
}
// English text equals `ServerError_<code>` in lib/i18n/domains/common.ts.
export const SALE_DEBT_CONTAINMENT_REFUSALS = {
  SALE_DEBT_COMPETING_RECEIVABLE_REFUSED:
    "A sale's customer debt is its sale invoice. A separate receivable cannot be created for a sale. Nothing has been changed.",
  SALE_HAS_LEGACY_RECEIVABLE:
    "This sale still has a separate receivable record that must be resolved before the sale can be completed, cancelled or deleted. Contact support. Nothing has been changed.",
  SALE_DEBT_RECEIPT_REFUSED:
    "Payments, credits and cheques for a sale cannot be recorded against a separate receivable. Nothing has been changed.",
  PAYMENT_LINKS_DISABLED: "Payment links are not available yet. Nothing has been changed.",
  CASH_SALE_BALANCE_UNPAID_REFUSED:
    "A cash sale can only be completed once the customer's full payment is recorded as a deposit. Record the remaining payment as a deposit first. Nothing has been changed.",
  CASH_SALE_TAX_FEES_WARRANTY_REFUSED:
    "A cash sale that includes tax, fees, a warranty or GAP cannot be completed yet, because its full amount cannot be recorded as a deposit. Complete it without them. Nothing has been changed.",
  UNLINKED_RECEIPT_OPEN_SALE_INVOICE_REFUSED:
    "This customer has a sale invoice that is not fully paid. A payment cannot be recorded without linking it to a sale yet. Record the payment as a deposit instead. Nothing has been changed.",
} as const satisfies Record<string, string>;

export function refuseSaleDebt(code: keyof typeof SALE_DEBT_CONTAINMENT_REFUSALS): never {
  return throwAppError(AppErrorCode[code], SALE_DEBT_CONTAINMENT_REFUSALS[code]);
}

/** Rows read per sale; a sale never legitimately has more than a handful. */
const LEGACY_ROW_READ_LIMIT = 100;

/**
 * T1/T2: every legacy `receivables` row for the sale, in any status. `by_sale`
 * has no org prefix, so every row is org-checked here. A read that hits the
 * limit cannot prove absence and is treated as present.
 */
export async function saleHasLegacyReceivable(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  saleId: Id<"sales">
): Promise<boolean> {
  const rows = await ctx.db
    .query("receivables")
    .withIndex("by_sale", (q) => q.eq("saleId", saleId))
    .take(LEGACY_ROW_READ_LIMIT + 1);
  return rows.length > LEGACY_ROW_READ_LIMIT || rows.some((row) => row.orgId === orgId);
}

/**
 * T1/T2: refuse while any legacy receivable row exists for the sale. Guards every
 * exit door: completion, completed-sale cancel, draft cancel (`sales.update`,
 * `applications.cancelApplication`) and `sales.softDelete`.
 */
export async function assertNoSaleLinkedLegacyReceivable(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  saleId: Id<"sales">
): Promise<void> {
  if (await saleHasLegacyReceivable(ctx, orgId, saleId)) refuseSaleDebt("SALE_HAS_LEGACY_RECEIVABLE");
}

/** W1: a caller may not attach a saleId to a new legacy receivable. */
export function assertNoSaleIdOnNewReceivable(saleId: Id<"sales"> | undefined): void {
  if (saleId) refuseSaleDebt("SALE_DEBT_COMPETING_RECEIVABLE_REFUSED");
}

/**
 * R1-R5: refuse a receipt, credit, cheque or allocation that targets a legacy
 * receivable carrying a saleId, or a caller that supplies a saleId of its own.
 * Finance-company instruments carry no saleId and are unaffected.
 */
export function assertReceivableNotSaleLinked(
  receivable: Pick<Doc<"receivables">, "saleId"> | null | undefined,
  callerSaleId?: Id<"sales">
): void {
  if (receivable?.saleId || callerSaleId) refuseSaleDebt("SALE_DEBT_RECEIPT_REFUSED");
}

/**
 * S1: refuse a subledger document that IS (or mirrors) a sale's customer debt:
 * source `sales` (the canonical sale invoice) or `legacy_receivable` whose
 * legacy row carries a saleId (same org). Any other source is unaffected.
 */
export async function assertSourceIsNotSaleDebt(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  source: { sourceType: string; sourceId: string }
): Promise<void> {
  if (source.sourceType === "sales") refuseSaleDebt("SALE_DEBT_RECEIPT_REFUSED");
  if (source.sourceType !== "legacy_receivable") return;
  const receivableId = ctx.db.normalizeId("receivables", source.sourceId);
  if (!receivableId) return;
  const receivable = await ctx.db.get(receivableId);
  if (receivable && receivable.orgId === orgId) assertReceivableNotSaleLinked(receivable);
}

/**
 * R1/R2: the pre-wrapper form for a receipt door. Refuses a caller-supplied
 * saleId outright and a receivable (same org) that carries one. A receivable
 * that does not exist, or belongs to another org, is left to the door's own
 * existing "not found" refusal so no cross-org fact is revealed.
 */
export async function assertReceiptTargetNotSaleLinked(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  target: { receivableId?: Id<"receivables">; saleId?: Id<"sales"> }
): Promise<void> {
  if (target.saleId) refuseSaleDebt("SALE_DEBT_RECEIPT_REFUSED");
  if (!target.receivableId) return;
  const receivable = await ctx.db.get(target.receivableId);
  if (receivable && receivable.orgId === orgId) assertReceivableNotSaleLinked(receivable);
}
