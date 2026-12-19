import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { supportedCurrencyScale } from "./money";
import { MANUAL_JOURNAL_MIXED_CURRENCY_CODE, resolveManualJournalCurrency } from "./manualJournalValidation";

/**
 * SCRUM-1142: a manual journal posts in the currency its preparer saved, never in whatever the chart and the organization
 * resolve to on the day it is approved. Design: docs/design/scrum1142-journal-currency-snapshot.md.
 *
 * This module is the ONE rule. Create, approval and the posting-engine hook all call it, so no door can agree with the live
 * resolution while another door agrees with the draft.
 */

/** The machine codes (a local table, like COMMISSION_BASE_UNUSABLE_CODE: the shared AppErrorCode registry file is at its size ceiling). */
export const ManualJournalCurrencyCode = {
  CHANGED: "MANUAL_JOURNAL_CURRENCY_CHANGED",
  UNRECORDED: "MANUAL_JOURNAL_CURRENCY_UNRECORDED",
  NOT_AS_ENTERED: "MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED",
  ORG_LOCKED: "ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT",
  /** Thrown by resolveManualJournalCurrency (convex/utils/manualJournalValidation.ts, which this module imports, so the literal lives there). */
  MIXED: MANUAL_JOURNAL_MIXED_CURRENCY_CODE,
} as const;

/**
 * THE one currency rule: trimmed, upper-case, and a code the product can price (the table `supportedCurrencyScale` reads).
 * Anything else is not a currency (null) and every caller refuses it. Callers compare canonical forms only.
 */
export function canonicalCurrency(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  const canonical = code.trim().toUpperCase();
  return supportedCurrencyScale(canonical) === null ? null : canonical;
}

/** English texts; `ServerError_<code>` in lib/i18n/domains/manualJournalCurrencyErrors.ts carries the same text with {placeholders} and the Arabic. */
export const manualJournalCurrencyChangedMessage = (savedCurrency: string, currentCurrency: string): string =>
  `This journal was saved in ${savedCurrency}, but it would now post in ${currentCurrency} because the currency of an account on it, or of the organization, changed after it was prepared. Nothing was posted and the draft is unchanged. Reject it, then enter the journal again.`;

export const MANUAL_JOURNAL_CURRENCY_UNRECORDED_MESSAGE =
  "This manual journal was prepared before its currency was recorded, so its amounts cannot be safely posted. Nothing was posted. Reject it and enter the journal again.";

export const manualJournalCurrencyNotAsEnteredMessage = (enteredCurrency: string, currentCurrency: string): string =>
  `These amounts were entered in ${enteredCurrency}, but this journal would be saved in ${currentCurrency}. Nothing was saved. Reload the form and enter the amounts again.`;

export const ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE =
  "The organization currency cannot be changed while a manual journal is waiting for approval. Its amounts are saved in the currency they were entered in, so the change is refused while it is pending. Approving it posts ledger entries, and posted entries lock the organization currency for good, so only rejecting it makes the change possible. A finance user other than the person who prepared it must reject it (an organization with one finance user needs a second one for this). Then change the currency.";

export function refuseCurrencyUnrecorded(): never {
  throw new ConvexError({ code: ManualJournalCurrencyCode.UNRECORDED, message: MANUAL_JOURNAL_CURRENCY_UNRECORDED_MESSAGE });
}

/** Create-side refusal: the caller converted its decimals with a currency the journal would not be saved in. */
export function refuseCurrencyNotAsEntered(entered: string, current: string): never {
  throw new ConvexError({
    code: ManualJournalCurrencyCode.NOT_AS_ENTERED,
    message: manualJournalCurrencyNotAsEnteredMessage(entered, current),
    enteredCurrency: entered,
    currentCurrency: current,
  });
}

/**
 * The saved currency of a stored draft in canonical form, or a refusal: a draft with no saved currency, or one that is not
 * already canonical and supported, was not written by `createManualJournal` and its amounts cannot be vouched for.
 */
export function savedCurrencyOf(draft: Pick<Doc<"manualJournalDrafts">, "currency">): string {
  const saved = canonicalCurrency(draft.currency);
  if (saved === null || saved !== draft.currency) refuseCurrencyUnrecorded();
  return saved;
}

/**
 * Approval and the engine hook: returns the draft's saved currency when the live resolution (account and bank restrictions,
 * else the organization currency) still equals it; refuses otherwise. Every other refusal of `resolveManualJournalCurrency`
 * (inactive account, foreign account, bank rules, line count) still applies because it is called here.
 */
export async function requireDraftCurrencyUnchanged(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  draft: Pick<Doc<"manualJournalDrafts">, "currency" | "lines">,
): Promise<string> {
  const saved = savedCurrencyOf(draft);
  const { currency } = await resolveManualJournalCurrency(ctx, orgId, draft.lines);
  const current = canonicalCurrency(currency);
  if (current !== saved) {
    throw new ConvexError({
      code: ManualJournalCurrencyCode.CHANGED,
      message: manualJournalCurrencyChangedMessage(saved, current ?? currency),
      savedCurrency: saved,
      currentCurrency: current ?? currency,
    });
  }
  return saved;
}

/**
 * Org-currency lock (convex/orgSettings.ts): a PENDING_APPROVAL manual journal draft stores minor units in the currency it
 * was saved in and posts nothing, so on a fresh organization nothing else locks the currency. Called only when no other
 * financial record locks it (otherwise the generic refusal is the honest one). Defence in depth: the approval refusal is
 * the control. One indexed probe on `by_org_status`.
 */
export async function refuseCurrencyChangeWhileDraftPending(
  ctx: Pick<MutationCtx, "db">,
  orgId: Id<"organizations">,
  storedCurrency: string,
  requestedCurrency: string,
): Promise<void> {
  // A correction of spelling only ("jod" to "JOD") changes no amount's meaning, so it is not a change for this lock.
  if ((canonicalCurrency(storedCurrency) ?? storedCurrency) === (canonicalCurrency(requestedCurrency) ?? requestedCurrency)) return;
  const pending = await ctx.db
    .query("manualJournalDrafts")
    .withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", "PENDING_APPROVAL"))
    .first();
  if (pending) {
    throw new ConvexError({ code: ManualJournalCurrencyCode.ORG_LOCKED, message: ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT_MESSAGE });
  }
}