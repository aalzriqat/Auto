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
