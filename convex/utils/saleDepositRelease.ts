import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { releaseHeldDeposit, type DepositTreatment } from "./depositHelpers";
import type { DepositMethod } from "./depositRecording";

/**
 * The refund or forfeiture of the deposits held for a sold car, decided by the sale's completion. Moved out of
 * `saleCompletion.ts` (SCRUM-963 size ceiling) with SCRUM-455's date rule; the release itself is `releaseHeldDeposit`.
 *
 * A release is dated at the sale's date, except where the caller supplies `cashMovementAt` (a cash finalize): the instant the
 * refund or forfeiture is decided, recorded as an instant rather than as a sale date.
 */
export async function releaseHeldDepositsForSale(
  ctx: MutationCtx,
  rows: ReadonlyArray<{ depositId: Id<"deposits"> }>,
  args: {
    orgId: Id<"organizations">;
    actorId: Id<"users">;
    saleDate: number;
    cashMovementAt?: number;
    depositResolution?: { refundMethod?: DepositMethod; bankAccountId?: Id<"bankAccounts"> };
  },
  saleId: Id<"sales">,
  treatment: Extract<DepositTreatment, "REFUND_TO_CUSTOMER" | "FORFEITED">
): Promise<void> {
  for (const row of rows) {
    await releaseHeldDeposit(ctx, {
      orgId: args.orgId,
      depositId: row.depositId,
      resolution: treatment === "REFUND_TO_CUSTOMER" ? "REFUNDED" : "FORFEITED",
      actorId: args.actorId,
      refundMethod: args.depositResolution?.refundMethod,
      bankAccountId: args.depositResolution?.bankAccountId,
      occurredAt: args.cashMovementAt ?? args.saleDate,
      occurredAtIsInstant: args.cashMovementAt !== undefined,
      saleId,
      treatment,
    });
  }
}
