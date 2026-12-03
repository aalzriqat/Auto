import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { checkPostingAllowed } from "./postingPeriod";
import { closeEntries } from "./scrum1083CloseEntries";
import { SCRUM1083_DOOR } from "./scrum1083DoorTargets";
import { SCRUM1083_DECEMBER_DATE, SCRUM1083_PAID_AT, SCRUM1083_PAYABLE_INCREASE } from "./scrum1083Targets";

/**
 * SCRUM-1083 (ONE-TIME, removable): the period every entry of the close must land in, taken from the owner-approved pins and never
 * from a row the door wrote. Everything dated up to the close instant belongs to the pinned November period (2), everything after it
 * to the pinned December period (3). The posting engine files an entry into whichever period `checkPostingAllowed` resolves, which is
 * the first period by start date that covers the date; so a second period covering the date would take the entries while a read-back
 * that compared the period with the one written would still pass.
 */
export const pinnedPeriodIdFor = (accountingDate: number): string => (accountingDate <= SCRUM1083_PAID_AT ? SCRUM1083_DOOR.periods.novId : SCRUM1083_DOOR.periods.decId);

/** Every date the door posts at: the close instant, the December date, the payable increase and each registered close entry. */
const doorDates = (): number[] => [...new Set([SCRUM1083_PAID_AT, SCRUM1083_DECEMBER_DATE, SCRUM1083_PAYABLE_INCREASE.accountingDate, ...closeEntries().map((entry) => entry.accountingDate)])];

/** Problems (empty when none): a door date whose posting period, as the engine resolves it now, is not exactly the pinned one. */
export async function periodResolutionProblems(ctx: Pick<QueryCtx, "db">, orgId: Id<"organizations">): Promise<string[]> {
  const problems: string[] = [];
  for (const date of doorDates()) {
    const resolved = await checkPostingAllowed(ctx as QueryCtx, orgId, date);
    const pinned = pinnedPeriodIdFor(date);
    if (!resolved.ok) problems.push(`no postable period for ${new Date(date).toISOString()}: ${resolved.reason}`);
    else if (String(resolved.periodId) !== pinned) problems.push(`the posting period for ${new Date(date).toISOString()} resolves to ${String(resolved.periodId)}, not the pinned ${pinned}`);
  }
  return problems;
}
