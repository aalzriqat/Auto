import type { Id } from "@/convex/_generated/dataModel";
import { isDenominationUnusable } from "./dealDenomination";

/**
 * SCRUM-1068 (ADR 2026-12-08, D6 and D13) - the figures the deal screen shows for settling the payment owed to
 * the finance company by SET-OFF, read from the deal cockpit. Nothing here decides anything the server decides:
 * every figure is a server field, and the doors re-check every rule. These functions only choose what is drawn.
 *
 *   F = `money.forward.dueMinor`           what the dealership owes the finance company onward (frozen)
 *   G = `forward.financeReceiptDueMinor`   what the company still has to remit: the purchase amount while no
 *                                          set-off is on the books, the purchase amount less the set-off after
 */

/** The pending request exactly as the cockpit serves it (`pendingForwardSetOff`, D13). */
export type PendingForwardSetOff = Readonly<{
  requestId: Id<"financeCompanyForwardSetOffRequests">;
  amountMinor: number;
  currency: string;
  adviceReference: string;
  reason: string;
  requestedByName: string;
  requestedAt: number;
  viewerIsRequester: boolean;
  viewerMayApprove: boolean;
}>;

/** The slice of the deal cockpit these figures read. Structural, so a test can pass a plain object. */
export type SetOffCockpitFacts = Readonly<{
  status?: string;
  forward?: Readonly<{
    applies?: boolean;
    state?: string;
    planV2?: boolean;
    mayRecord?: boolean;
    transferConfirmed?: boolean;
    onBooksMethod?: "SET_OFF";
    financeReceiptDueMinor?: number | null;
  }> | null;
  money?: Readonly<{ forward?: Readonly<{ dueMinor: number }> | null }> | null;
  pendingForwardSetOff?: PendingForwardSetOff | null;
}>;

function forwardDueOf(facts: SetOffCockpitFacts | null | undefined): number | null {
  const due = facts?.money?.forward?.dueMinor;
  return typeof due === "number" && Number.isFinite(due) ? due : null;
}

function receiptDueOf(facts: SetOffCockpitFacts | null | undefined): number | null {
  const due = facts?.forward?.financeReceiptDueMinor;
  return typeof due === "number" && Number.isFinite(due) ? due : null;
}

/**
 * D6: the amount the confirm-disbursement dialog shows AND sends. The server's projected receipt due when the
 * cockpit carries it; otherwise the frozen net (a backend that predates the field, or a caller it is withheld from).
 * `setOffMinor` is the part of the frozen net already settled by set-off, 0 when none.
 */
export function receiptDueAfterSetOff(
  frozenNetMinor: number | undefined,
  facts: SetOffCockpitFacts | null | undefined,
): { dueMinor: number; setOffMinor: number } | null {
  const served = receiptDueOf(facts);
  if (served === null) return frozenNetMinor === undefined ? null : { dueMinor: frozenNetMinor, setOffMinor: 0 };
  const setOffMinor = frozenNetMinor !== undefined && frozenNetMinor > served ? frozenNetMinor - served : 0;
  return { dueMinor: served, setOffMinor };
}

/** What a set-off request would settle: F against G, leaving G - F for the company to remit. */
export type SetOffOffer = Readonly<{ forwardDueMinor: number; purchaseMinor: number; receiptAfterMinor: number }>;

/**
 * Whether to OFFER a set-off request, and on what figures. Only for a viewer the doors would let in
 * (`forward.mayRecord` is exactly their permission pair), on a closed deal whose payment to the company is still
 * due, with no request pending and 0 < F < G. Hiding is a courtesy: the request door re-checks all of it.
 * `pendingForwardSetOff` must be served (null, not absent): an older backend has no door to call.
 */
export function setOffRequestOffer(facts: SetOffCockpitFacts | null | undefined): SetOffOffer | null {
  const forward = facts?.forward;
  if (!facts || !forward || facts.pendingForwardSetOff !== null) return null;
  if (facts.status !== "CLOSED" || forward.applies !== true || forward.state !== "DUE") return null;
  if (forward.planV2 !== true || forward.mayRecord !== true || forward.transferConfirmed === true) return null;
  if (forward.onBooksMethod === "SET_OFF") return null;
  const forwardDueMinor = forwardDueOf(facts);
  const purchaseMinor = receiptDueOf(facts);
  if (forwardDueMinor === null || purchaseMinor === null) return null;
  if (forwardDueMinor <= 0 || forwardDueMinor >= purchaseMinor) return null;
  return { forwardDueMinor, purchaseMinor, receiptAfterMinor: purchaseMinor - forwardDueMinor };
}

/**
 * SCRUM-1122: the pending request as the deal screen SHOWS it: served, and its strip drawn, which needs amounts
 * that can be spelled (`DealPreRailNotices` draws the strip only with the deal's money formatter). While this is
 * non-null the cash payment of the same amount is withheld in favour of the strip's approve and cancel; when the
 * strip cannot be drawn the cash payment stays offered, so the operator is never left with neither.
 */
export function pendingSetOffOnScreen(
  facts: (SetOffCockpitFacts & object) | null | undefined,
): Readonly<{ viewerIsRequester: boolean }> | null {
  const request = facts?.pendingForwardSetOff;
  if (!request || isDenominationUnusable(facts)) return null;
  return { viewerIsRequester: request.viewerIsRequester };
}

/**
 * D13: the pending request, with G beside it when the viewer may see it (nothing is set off yet, so the served
 * receipt due is still G). Null when no request is pending or the viewer may not see it.
 */
export function pendingSetOff(
  facts: SetOffCockpitFacts | null | undefined,
): { request: PendingForwardSetOff; purchaseMinor: number | null } | null {
  const request = facts?.pendingForwardSetOff;
  return request ? { request, purchaseMinor: receiptDueOf(facts) } : null;
}

/**
 * D11: the set-off on the books, for the screen to say truthfully that the payment to the finance company was
 * settled without cash. Null when no set-off is on the books or the viewer may not see the figures.
 * `receiptConfirmed`: the company's remittance is confirmed. The server keeps `financeReceiptDueMinor` at G - F
 * after it, so that figure is then what was RECEIVED, no longer what is still due.
 */
export function onBooksSetOff(
  facts: SetOffCockpitFacts | null | undefined,
): { setOffMinor: number; receiptDueMinor: number | null; receiptConfirmed: boolean } | null {
  if (facts?.forward?.onBooksMethod !== "SET_OFF") return null;
  const setOffMinor = forwardDueOf(facts);
  return setOffMinor === null
    ? null
    : { setOffMinor, receiptDueMinor: receiptDueOf(facts), receiptConfirmed: facts.forward.transferConfirmed === true };
}
