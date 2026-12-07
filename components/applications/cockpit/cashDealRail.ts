/**
 * SCRUM-455 (docs/adr/2026-12-05-scrum455-cash-deal-without-finance-steps.md): whether the deal on screen is a CASH deal,
 * read from the server's own answer rather than re-derived here.
 *
 * The server classifies with `isCashDealApplication` (no finance company, mode CASH or none recorded, no financed sale plan)
 * and publishes the verdict on the rail: `applyCashDealStages` marks CREDIT_DECISION NOT_APPLICABLE on a cash deal, and no
 * other rule ever makes that stage NOT_APPLICABLE. Reading the stage keeps one classifier, so this screen cannot drift from
 * the gates that refuse a financier step or a rejection on a cash deal. A stopped deal shows STOPPED instead; it offers no
 * credit decision either way.
 */
export function isCashDealRail(
  stages: ReadonlyArray<{ key: string; state: string }> | null | undefined,
): boolean {
  return (stages ?? []).some((stage) => stage.key === "CREDIT_DECISION" && stage.state === "NOT_APPLICABLE");
}

/**
 * SCRUM-1099: the finance company's stages, exactly the ones `applyCashDealStages` (convex/utils/dealStageFacts.ts) marks
 * NOT_APPLICABLE on a cash deal. Pinned to that list by `cashDealRailHidden.test.tsx`, so the two cannot drift.
 */
export const CASH_RAIL_HIDDEN_STAGE_KEYS: ReadonlySet<string> = new Set([
  "CREDIT_DECISION",
  "APPRAISAL",
  "APPROVED_PURCHASE",
  "DISBURSEMENT",
]);

/**
 * SCRUM-1099 (decision SCRUM-1099#c26767): a cash deal never has a lender, so its rail leaves out the lender stages the
 * server marked NOT_APPLICABLE instead of drawing "Not needed" rows for steps nobody can take. They are removed from the
 * list, not hidden with CSS, so they are absent from the accessibility tree and from every "step n of m" count.
 *
 * Only a cash rail (`isCashDealRail`, the server's verdict) changes, and only a stage that is both a lender stage and
 * NOT_APPLICABLE: a DISBURSEMENT the server kept on its financed rule (a financier leg after finalization) stays, and so
 * does any other "Not needed" row. Any other rail, financed or lease included, comes back with the same stage objects in
 * the same order.
 */
export function withoutCashLenderStages<S extends Readonly<{ key: string; state: string }>>(
  stages: ReadonlyArray<S>,
): S[] {
  if (!isCashDealRail(stages)) return [...stages];
  return stages.filter((stage) => !(stage.state === "NOT_APPLICABLE" && CASH_RAIL_HIDDEN_STAGE_KEYS.has(stage.key)));
}
