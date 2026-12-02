import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

// Moved out of financedSaleRecognition.ts (SCRUM-963 size ceiling); unchanged.
/** Whether a deposit taken for this deal's car was already refunded or forfeited before finalizing. */
export async function hasSettledAwayQuoteDeposit(
  ctx: QueryCtx | MutationCtx,
  app: Doc<"financeApplications">
): Promise<boolean> {
  for (const status of ["REFUNDED", "FORFEITED"] as const) {
    for await (const deposit of ctx.db
      .query("deposits")
      .withIndex("by_quote_status", (q) => q.eq("quoteId", app.quoteId).eq("status", status))) {
      if (deposit.isDeleted !== true && deposit.vehicleId === app.vehicleId) return true;
    }
  }
  return false;
}
