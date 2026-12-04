import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getOrgCurrency } from "../accounting/workflowHooks";
import { cashCompletionTerms, type CashCompletionTerms, type PayFirstDepositTreatment } from "./cashCompletionTerms";
import { toMinorUnits } from "./money";
import { calendarDateInTimeZone, calendarDateOfKey, instantRangeOfCalendarDate, isUtcMidnight, type CalendarDate } from "./orgBusinessDay";

/**
 * SCRUM-968: the single reader of a cash application's balance approval (ADR 2026-12-02).
 *
 * LEAF MODULE: imports only the shared terms function, money and the org currency, so the request door, the completion
 * gates, the handover gate and readiness can all import it without a cycle. (It reads the deal mode inline instead of
 * through `dealModeOf`, which lives in a module that imports the completion code.)
 *
 * It judges NOTHING about time or the switch on its own: `Date.now()` is frozen inside a query, so a caller that needs a
 * validity verdict passes `now` from inside a mutation. A query-side caller (a screen or a readiness check) may show the
 * verdict but must never act on it.
 */

const LIVE_APPROVAL_READ_LIMIT = 2;

/**
 * The calendar day a promised date names. The screen sends the chosen date as a CALENDAR KEY, its UTC midnight (lib/dateInput.ts
 * `dateInputToUtcMs`), and a key is read by its UTC calendar date: placing it in a zone west of UTC would name the day before.
 * Any other integer is an instant and is read in the organisation's zone (the same two-kind rule as `paymentDateKindOfCalendarInput`).
 */
function promisedCalendarDate(timeZone: string, promisedDate: number): CalendarDate {
  return isUtcMidnight(promisedDate) ? calendarDateOfKey(promisedDate) : calendarDateInTimeZone(timeZone, promisedDate);
}

/**
 * The last millisecond of the calendar day the customer promised to pay on, in the ORGANISATION's time zone, so the day ends at
 * local midnight and not at UTC midnight. Instants of consecutive org days tile the timeline, so this is one millisecond before
 * the next local day begins.
 */
export function endOfPromisedDayMs(promisedDate: number, timeZone: string): number {
  return instantRangeOfCalendarDate(timeZone, promisedCalendarDate(timeZone, promisedDate)).end;
}
/** Terms of a cash APPLICATION deal as the completion will recompute them (SOURCED cars and non-cash modes are refused). */
export async function applicationCashTerms(
  ctx: QueryCtx | MutationCtx,
  app: Doc<"financeApplications">,
  treatment?: PayFirstDepositTreatment
): Promise<CashCompletionTerms> {
  const quote = await ctx.db.get(app.quoteId);
  if (!quote || quote.orgId !== app.orgId) return { kind: "UNDECIDABLE" };
  const mode = app.quoteModeAtSubmission ?? quote.mode;
  if (mode !== "CASH" || app.financedSalePlanVersion !== undefined) return { kind: "NOT_CASH" };
  const vehicle = await ctx.db.get(app.vehicleId);
  if (!vehicle || vehicle.orgId !== app.orgId) return { kind: "UNDECIDABLE" };
  const currency = await getOrgCurrency(ctx, app.orgId);
  return cashCompletionTerms(ctx, {
    quoteId: quote._id,
    vehicleId: vehicle._id,
    currency,
    // A cash application's invoice is the quote price: tax, fees, warranty and GAP are out of scope (the completion
    // refuses them), so the billed lines reduce to the vehicle line. The completion recomputes the invoice from its own
    // billed lines and a disagreement changes the fingerprint, so an approval can only fail closed.
    invoiceMinor: toMinorUnits(quote.vehiclePrice, currency),
    financingType: "CASH",
    treatment,
    settlesDirectToSupplierOnSourcedStock: false,
    opening: { orgId: app.orgId, customerId: app.customerId },
    scope: { sourced: vehicle.sourceType === "SOURCED" },
  });
}

function sameOrgDay(timeZone: string, a: number | undefined, b: number): boolean {
  if (a === undefined) return false;
  const first = promisedCalendarDate(timeZone, a);
  const second = promisedCalendarDate(timeZone, b);
  return first.year === second.year && first.month === second.month && first.day === second.day;
}
export type ApprovalVerdict =
  | { valid: true }
  | { valid: false; reason: "NOT_APPROVED" | "TERMS_CHANGED" | "DATE_CHANGED" | "PROMISE_EXPIRED" | "NOT_CASH" };

/**
 * Whether `approval` still covers `terms` for `app` at `now`. A passed promised date voids the approval ONLY before
 * handover: afterwards the car is gone, the deal must be able to finish, and the overdue balance is chased as a debt.
 */
export function approvalVerdict(
  approval: Doc<"cashSaleBalanceApprovals">,
  app: Doc<"financeApplications">,
  terms: CashCompletionTerms,
  now: number,
  timeZone: string
): ApprovalVerdict {
  if (approval.status !== "APPROVED") return { valid: false, reason: "NOT_APPROVED" };
  if (terms.kind !== "CASH") return { valid: false, reason: "NOT_CASH" };
  if (terms.fingerprint !== approval.termsFingerprint || terms.balanceMinor !== approval.balanceMinor) {
    return { valid: false, reason: "TERMS_CHANGED" };
  }
  // The customer promised a DAY, not an instant: the same calendar day in the organisation's zone is the same promise.
  if (!sameOrgDay(timeZone, app.expectedPaymentDate, approval.promisedDate)) return { valid: false, reason: "DATE_CHANGED" };
  if (app.vehicleHandoverAt === undefined && now > endOfPromisedDayMs(approval.promisedDate, timeZone)) {
    return { valid: false, reason: "PROMISE_EXPIRED" };
  }
  return { valid: true };
}

export type LiveApproval =
  | { kind: "NONE" }
  | { kind: "AMBIGUOUS" }
  | { kind: "ONE"; approval: Doc<"cashSaleBalanceApprovals"> };

/** The application's APPROVED, unconsumed approval. Two means the invariant broke elsewhere, so none is honoured. */
export async function findApprovedApproval(
  ctx: QueryCtx | MutationCtx,
  orgId: Id<"organizations">,
  applicationId: Id<"financeApplications">
): Promise<LiveApproval> {
  const rows = await ctx.db
    .query("cashSaleBalanceApprovals")
    .withIndex("by_org_application_status", (q) => q.eq("orgId", orgId).eq("applicationId", applicationId).eq("status", "APPROVED"))
    .take(LIVE_APPROVAL_READ_LIMIT);
  if (rows.length === 0) return { kind: "NONE" };
  if (rows.length > 1) return { kind: "AMBIGUOUS" };
  return { kind: "ONE", approval: rows[0] };
}

/** Marks the approval used by the sale this mutation just created. Call only inside the completing mutation. */
export async function consumeApproval(
  ctx: MutationCtx,
  approval: Doc<"cashSaleBalanceApprovals">,
  saleId: Id<"sales">
): Promise<void> {
  await ctx.db.patch(approval._id, { status: "CONSUMED", consumedBySaleId: saleId, consumedAt: Date.now() });
}
