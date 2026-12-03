import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { CLOSE_DIFFERENCE_DEF } from "../utils/closeDifferenceChart";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import { ensureSystemAccountFromDef } from "./chartAccountsProvision";

/**
 * SCRUM-1083: the same checks and the same insert as `ensureSystemAccount`, for an account whose definition is NOT in
 * DEFAULT_CHART (so no other organisation receives it). The definition comes from utils/closeDifferenceChart.ts.
 */
export async function ensureCloseDifferenceAccount(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  actorId: Id<"users">
): Promise<"ALREADY_ACTIVE" | "CREATED"> {
  return await ensureSystemAccountFromDef(ctx, orgId, actorId, SYSTEM_KEYS.UNEXPLAINED_CLOSE_DIFFERENCE, CLOSE_DIFFERENCE_DEF);
}