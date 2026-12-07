import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isChartInitialized } from "../accounting/chartAccountsRead";
import { reasonOf, type ClosingReadinessReason } from "../../lib/closingReadinessReasonCodes";
import { getOpenPeriodForDate } from "./postingPeriod";

const HANDOVER_PENDING_MESSAGE =
  "The sale is recognised on the vehicle handover date, and the handover is not registered yet. Register it before finalizing.";
const PERIOD_NOT_OPEN_MESSAGE =
  "The vehicle was handed over on a date that has no open accounting period, so the sale cannot be recognised. Open or reopen that period before finalizing.";
/** Closing readiness' statement of an unusable cash handover; equals the EN text of reason code RECOGNITION_HANDOVER_INVALID. */
const HANDOVER_INVALID_MESSAGE =
  "The recorded vehicle handover time is not a real past instant, so the sale cannot be dated for recognition. Have the handover reviewed before finalizing.";

/** A recorded handover is a real past instant: a safe non-negative integer no later than `now`, with no tolerance window. */
const isRealHandoverInstant = (handoverAt: number, now: number): boolean =>
  Number.isSafeInteger(handoverAt) && handoverAt >= 0 && handoverAt <= now;

/**
 * SCRUM-455: THE instant a sale that is recognised on the vehicle handover is dated at, and so the period its revenue, its
 * cost of sale and the other sale postings of its finalize (receivable, deposit application, commission) land in. A deposit
 * the finalize refunds or forfeits is a decision taken at finalize and is dated then (`assertCashMovementPeriodOpen`). One rule
 * for the financed server-derived plan (`financedSaleRecognitionDate`) and for a cash application (`cashSaleRecognitionDate`).
 *
 * No recorded handover cannot be dated, so it is refused rather than dated at the wall clock. A recorded one must be a real
 * past instant: a safe non-negative integer no later than the moment of finalization, with NO tolerance window.
 */
export function handoverRecognitionDate(handoverAt: number | undefined, finalizedAt: number): number {
  if (handoverAt === undefined) throw new ConvexError(HANDOVER_PENDING_MESSAGE);
  if (!isRealHandoverInstant(handoverAt, finalizedAt)) {
    throw new ConvexError(
      `This deal's recorded handover time (${handoverAt}) is not a real past instant, so the sale cannot be dated for recognition. Have the handover reviewed before finalizing.`
    );
  }
  return handoverAt;
}

/**
 * The date a CASH application's sale is recognised on (SCRUM-455): its vehicle handover, never the finalize instant and never
 * a legal invoice date. Refuses, before the caller's first write, a handover that cannot be dated or that falls in a period
 * with no open accounting period: `completeSale` would otherwise write the sale and only QUEUE its posting into a period nobody
 * can post to, leaving the sale recorded and the ledger without it. An org with no chart posts nothing, so there is no period to
 * judge. Closing readiness judges the same rule (`cashRecognitionReadiness`).
 */
export async function cashSaleRecognitionDate(
  ctx: MutationCtx,
  app: Pick<Doc<"financeApplications">, "vehicleHandoverAt"> & { orgId: Id<"organizations"> },
  finalizedAt: number
): Promise<number> {
  const handoverAt = handoverRecognitionDate(app.vehicleHandoverAt, finalizedAt);
  if ((await isChartInitialized(ctx, app.orgId)) && (await getOpenPeriodForDate(ctx, app.orgId, handoverAt)) === null) {
    throw new ConvexError(PERIOD_NOT_OPEN_MESSAGE);
  }
  return handoverAt;
}

/**
 * The RECOGNITION_PERIOD_OPEN verdict of a CASH application (SCRUM-455), the same rule `cashSaleRecognitionDate` applies, so the
 * screen never says ready for a finalize that refuses: a missing handover, then one that is not a real past instant (judged before
 * any chart or period), then, for an org with a chart, a handover in a period that is not open.
 */
export async function cashRecognitionReadiness(
  ctx: QueryCtx | MutationCtx,
  app: Pick<Doc<"financeApplications">, "vehicleHandoverAt"> & { orgId: Id<"organizations"> }
): Promise<["READY" | "BLOCKED" | "NOT_APPLICABLE", ClosingReadinessReason | null]> {
  const handoverAt = app.vehicleHandoverAt;
  if (handoverAt === undefined) return ["BLOCKED", reasonOf("RECOGNITION_HANDOVER_PENDING", HANDOVER_PENDING_MESSAGE)];
  if (!isRealHandoverInstant(handoverAt, Date.now())) {
    return ["BLOCKED", reasonOf("RECOGNITION_HANDOVER_INVALID", HANDOVER_INVALID_MESSAGE)];
  }
  if (!(await isChartInitialized(ctx, app.orgId))) return ["NOT_APPLICABLE", null];
  if ((await getOpenPeriodForDate(ctx, app.orgId, handoverAt)) === null) {
    return ["BLOCKED", reasonOf("RECOGNITION_PERIOD_NOT_OPEN", PERIOD_NOT_OPEN_MESSAGE)];
  }
  return ["READY", null];
}

/**
 * SCRUM-455: a deposit refunded or forfeited by a cash finalize is dated at the finalize instant, the moment it is decided. Refused
 * here, before the caller's first write, when that instant lies in no open accounting period: the release would otherwise be
 * written and only queued for the ledger. An org with no chart posts nothing, so there is no period to judge.
 */
export async function assertCashMovementPeriodOpen(ctx: MutationCtx, orgId: Id<"organizations">, movementAt: number): Promise<void> {
  if ((await isChartInitialized(ctx, orgId)) && (await getOpenPeriodForDate(ctx, orgId, movementAt)) === null) {
    throw new ConvexError(
      "The deposit's refund or forfeiture is dated today, and today has no open accounting period, so it cannot be recorded. Open or reopen the current period before finalizing."
    );
  }
}
