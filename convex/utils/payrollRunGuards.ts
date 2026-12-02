import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

// Payroll run guards moved out of convex/payroll.ts (SCRUM-963 size ceiling); behavior unchanged.
/**
 * Every stored minor-unit amount is meaningful only in its own currency, and
 * payroll performs no conversion — mixing currencies would silently misvalue
 * pay. Reject rather than guess.
 */
export function assertSameCurrency(recordCurrency: string, runCurrency: string, what: string): void {
  if (recordCurrency !== runCurrency) {
    throw new ConvexError(
      `Cannot process ${what} in ${recordCurrency} on a ${runCurrency} payroll run. Currencies must match.`
    );
  }
}

/** True while a payroll accrual for this key is still queued (not yet posted). */
export async function accrualStillQueued(
  ctx: MutationCtx,
  orgId: Id<"organizations">,
  idempotencyKey: string
): Promise<boolean> {
  const pending = await ctx.db
    .query("pendingAccountingEvents")
    .withIndex("by_org_idempotency", (q) => q.eq("orgId", orgId).eq("idempotencyKey", idempotencyKey))
    .filter((q) => q.neq(q.field("status"), "POSTED"))
    .first();
  return pending !== null;
}
