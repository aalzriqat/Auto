/**
 * SCRUM-1067 - the rules around the approval letter of a MANUAL finance company
 * ("Other"): which name the payer carries, which application may take a letter,
 * and the refusals. Kept out of `financingEconomics.ts` (a file that may only
 * shrink); `recordManualFinanceApproval` and its neighbours call these.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { throwAppError } from "./errors";
import { financierNameKey } from "./financierNameKey";
import { DEAL_ECONOMICS_FORWARD_LIVE_REFUSAL, refuseWhileForwardLive } from "./financeCompanyForward";
import {
  MANUAL_FINANCE_LETTER_NOT_APPROVED_REFUSAL,
  MANUAL_FINANCE_QUOTATION_REFUSAL,
  MANUAL_FINANCIER_IS_CONFIGURED_COMPANY_REFUSAL,
} from "./manualFinanceRefusals";

/** Most letters the name-suggestion read looks at. It bounds letters, not distinct financiers. */
const FINANCIER_SUGGESTION_SCAN_BOUND = 300;
/** An organisation has a handful of configured finance companies; this bound is far above that. */
const CONFIGURED_COMPANY_NAME_SCAN_BOUND = 200;

/** The answer of the quotation suggestion for a manual deal: unavailable, never a throw. */
export function noQuotationAnswer(currency: string) {
  return { appliedLtvPercent: undefined, currency, ruleVersion: undefined, available: false as const, reason: "MANUAL_FINANCE_NO_QUOTATION" };
}

/** A manual-company deal never has a submitted quotation; its figures come from the letter. */
export function refuseQuotation(): never {
  return throwAppError(MANUAL_FINANCE_QUOTATION_REFUSAL.code, MANUAL_FINANCE_QUOTATION_REFUSAL.message);
}

/** The letter belongs to an APPROVED application, not to one still under a credit decision. */
function assertManualLetterApproved(app: Pick<Doc<"financeApplications">, "status">): void {
  if (app.status !== "APPROVED") {
    throwAppError(MANUAL_FINANCE_LETTER_NOT_APPROVED_REFUSAL.code, MANUAL_FINANCE_LETTER_NOT_APPROVED_REFUSAL.message);
  }
}

/**
 * S is the amount a live payment to the financier was made for, so a letter change under that
 * payment would strand the receivable and the payment: refused with no writes.
 */
export async function assertLetterChangeAllowed(
  ctx: QueryCtx,
  app: Parameters<typeof refuseWhileForwardLive>[1]
): Promise<void> {
  await refuseWhileForwardLive(ctx, app, DEAL_ECONOMICS_FORWARD_LIVE_REFUSAL);
}

/**
 * The display name a typed financier name is stored under, and its comparison key. A name equal
 * to a configured company's is refused (that company's own row is the payer); the same company
 * typed again takes the display name already in use in this organisation, so one payer is not
 * spread over spellings. Posted rows are never rewritten.
 */
export async function payerFor(
  ctx: QueryCtx,
  app: Pick<Doc<"financeApplications">, "_id" | "orgId" | "status" | "manualApproval">,
  typedName: string
): Promise<{ financierName: string; nameKey: string }> {
  const orgId = app.orgId;
  assertManualLetterApproved(app);
  const nameKey = financierNameKey(typedName);
  // The collision is checked for a NEW name only. A letter already holding this name was accepted when no company
  // had it; a company configured later must not block an S correction or an identical retry on that letter.
  const stored = app.manualApproval;
  const storedKey = stored === undefined ? undefined : (stored.financierNameKey ?? financierNameKey(stored.financierName));
  if (storedKey !== nameKey) {
    const configured = await ctx.db
      .query("financeCompanies")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .take(CONFIGURED_COMPANY_NAME_SCAN_BOUND);
    if (configured.some((company) => financierNameKey(company.name) === nameKey)) {
      throwAppError(
        MANUAL_FINANCIER_IS_CONFIGURED_COMPANY_REFUSAL.code,
        MANUAL_FINANCIER_IS_CONFIGURED_COMPANY_REFUSAL.message
      );
    }
  }
  const sameKey = await ctx.db
    .query("financeApplications")
    .withIndex("by_org_manual_financier_key", (q) =>
      q.eq("orgId", orgId).eq("manualApproval.financierNameKey", nameKey)
    )
    .take(2);
  const inUse = sameKey.find((row) => row._id !== app._id)?.manualApproval?.financierName;
  return { financierName: inUse ?? typedName, nameKey };
}

/**
 * The finance names this organisation has already typed on an approval letter, one per company
 * (de-duplicated by key). Scoped to `orgId` by index and bounded. Letters entered before the key
 * existed carry none and are not offered until their letter is next corrected.
 */
export async function listManualFinancierNames(ctx: QueryCtx, orgId: Id<"organizations">): Promise<string[]> {
  const letters = await ctx.db
    .query("financeApplications")
    .withIndex("by_org_manual_financier_key", (q) => q.eq("orgId", orgId).gt("manualApproval.financierNameKey", ""))
    .take(FINANCIER_SUGGESTION_SCAN_BOUND);
  const byKey = new Map<string, string>();
  for (const row of letters) {
    const key = row.manualApproval?.financierNameKey;
    const name = row.manualApproval?.financierName;
    if (key !== undefined && name !== undefined && !byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()];
}
