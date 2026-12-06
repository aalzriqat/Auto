import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isCashCompletion } from "./cashCompletionTerms";
import { AppErrorCode, throwAppError } from "./errors";

/**
 * SCRUM-455 (docs/adr/2026-12-05-scrum455-cash-deal-without-finance-steps.md): the ONE answer to "is this application a cash deal?".
 *
 * A cash deal is a finance application that has no finance company, whose mode is CASH (or was never recorded), and that no
 * financed sale plan governs. Every finance-only gate, stage and writer asks this, so none can disagree with another: the document
 * rules, the stage rail, the financier-step writers, the rejection door and the no-cost closeout (`cashCloseoutApplies`).
 *
 * LEAF MODULE: it imports only the sale-level cash predicate (`isCashCompletion`, which it reuses rather than restates) and the
 * error codes, so the deal domain, the document module and the readers can all import it without a cycle. `dealModeOf` lives here
 * for the same reason; `financedSaleRecognition` re-exports it.
 */

/** The deal modes a quote or application carries. */
export type DealMode = NonNullable<Doc<"financeApplications">["quoteModeAtSubmission"]>;

/**
 * The deal's mode as finalizeDeal reads it: frozen at submission, else the
 * quote's (same organization only).
 */
export async function dealModeOf(ctx: Pick<QueryCtx, "db">, app: Doc<"financeApplications">): Promise<DealMode | undefined> {
  if (app.quoteModeAtSubmission !== undefined) return app.quoteModeAtSubmission;
  const quote = await ctx.db.get(app.quoteId);
  return quote && quote.orgId === app.orgId ? quote.mode : undefined;
}

/**
 * The pure classifier. `mode` is the deal's mode as `dealModeOf` reads it (a quote that is not saved yet passes its own).
 * No finance company, mode CASH or none recorded, and no financed sale plan: `isCashCompletion` answers the last part, so the sale-level
 * and the application-level predicates are one rule.
 */
export function isCashDealApplication(
  app: Pick<Doc<"financeApplications">, "companyId"> & Partial<Pick<Doc<"financeApplications">, "financedSalePlanVersion">>,
  mode: DealMode | undefined,
): boolean {
  return app.companyId === undefined && (mode === undefined || mode === "CASH") &&
    isCashCompletion({ financedSalePlan: app.financedSalePlanVersion });
}

/** The classifier asked of a stored application, reading its mode the way every reader does. */
export async function isCashDeal(ctx: Pick<QueryCtx, "db">, app: Doc<"financeApplications">): Promise<boolean> {
  return isCashDealApplication(app, await dealModeOf(ctx, app));
}

/**
 * Whether a company document rule applies to a deal: an org-wide rule, or one for the deal's own finance company, and NEVER on a
 * cash deal (owner ruling SCRUM-455 c26716: a cash buyer owes no documents). The one predicate behind the rows created at
 * intake, the approval and finalize gate, the cockpit checklist and every document command.
 */
export function documentRuleAppliesToDeal(
  rule: Pick<Doc<"companyDocumentRules">, "companyId">,
  quote: Pick<Doc<"quotes">, "companyId"> | null,
  cashDeal: boolean,
): boolean {
  if (cashDeal) return false;
  return !rule.companyId || rule.companyId === quote?.companyId;
}

/** English text of each refusal; the same words are the English entries of `ServerError_<code>` in lib/i18n/domains/sales/settlementErrors.ts (a test pins it). */
export const CASH_DEAL_NO_FINANCIER_STEP_MESSAGE =
  "This is a cash deal, so no finance company is involved. A finance company's quotation, appraisal, approved purchase amount, payment or receipt cannot be recorded on it. Nothing has been changed.";
export const CASH_DEAL_CANNOT_BE_REJECTED_MESSAGE =
  "A cash deal cannot be rejected, because no lender decides it. Cancel the deal instead. Nothing has been changed.";

export function refuseFinancierStepOnCashDeal(): never {
  return throwAppError(AppErrorCode.CASH_DEAL_NO_FINANCIER_STEP, CASH_DEAL_NO_FINANCIER_STEP_MESSAGE);
}

/**
 * Called by every writer of a financier quotation, appraisal, approved purchase amount, appraisal-gap resolution, forward, receipt or
 * disbursement, right after it has loaded (and tenant-checked) the application and before it writes anything. A cash deal has no
 * financier to record any of these for.
 */
export async function assertNoFinancierStepOnCashDeal(ctx: Pick<MutationCtx, "db">, app: Doc<"financeApplications">): Promise<void> {
  if (await isCashDeal(ctx, app)) refuseFinancierStepOnCashDeal();
}

/** Rejecting is a lender's decision; a cash deal has no lender, so it is cancelled. */
export async function assertCashDealIsNotRejected(ctx: Pick<MutationCtx, "db">, app: Doc<"financeApplications">): Promise<void> {
  if (await isCashDeal(ctx, app)) throwAppError(AppErrorCode.CASH_DEAL_CANNOT_BE_REJECTED, CASH_DEAL_CANNOT_BE_REJECTED_MESSAGE);
}
