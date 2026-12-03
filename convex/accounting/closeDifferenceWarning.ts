import type { Id } from "../_generated/dataModel";
import { openingDatabase, verifyOpeningRead, type OpeningReadCtx } from "../utils/openingSourceIdentity";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import { getControlAccountBalancesAsOf } from "./accountSnapshots";

/**
 * SCRUM-1083: whether account 1910 (the owner-approved, unexplained November 2026 close difference) carries a balance at the
 * period end. Mirrors `openingSuspenseIsOpen` (accountingReports.ts): a statement needs a COMPLETE balance read, and an
 * incomplete one is UNAVAILABLE, never CLEAR. An organisation without the account is CLEAR (it never had the difference).
 */
const CLOSE_DIFFERENCE_READ_LIMIT = 2000;

export type CloseDifferenceState = "OPEN" | "CLEAR" | "UNAVAILABLE";

export async function closeDifferenceIsOpen(ctx: OpeningReadCtx, orgId: Id<"organizations">, cutoff: number): Promise<CloseDifferenceState> {
  return verifyOpeningRead(ctx, async (guarded): Promise<CloseDifferenceState> => {
    const account = await openingDatabase(guarded).query("chartOfAccounts")
      .withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", SYSTEM_KEYS.UNEXPLAINED_CLOSE_DIFFERENCE)).first();
    if (!account) return "CLEAR";
    const gl = await getControlAccountBalancesAsOf(guarded, orgId, [account._id], cutoff, CLOSE_DIFFERENCE_READ_LIMIT, true);
    if (gl.status !== "OK") return "UNAVAILABLE";
    return gl.balances.some((balance) => balance.debitMinor !== balance.creditMinor) ? "OPEN" : "CLEAR";
  }, () => "UNAVAILABLE");
}
