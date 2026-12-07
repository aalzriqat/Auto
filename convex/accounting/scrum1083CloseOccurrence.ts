import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { AppErrorCode, throwAppError } from "../utils/errors";
import { SCRUM1083_CLOSE_INSTANT } from "../utils/scrum1083CloseEntryPayload";

/**
 * SCRUM-1083: the ordinary payroll and advance events the November 2026 close wrote through the existing payroll hooks
 * (PAYROLL_ACCRUED, PAYROLL_PAID, EMPLOYEE_ADVANCE_PAID, EMPLOYEE_ADVANCE_RECOVERED) are as permanent as its own close
 * entries: a journal-only reversal would leave the run PAID and November profit off the owner-approved figure. They share
 * their event types with every other payroll event, so the type cannot tell them apart. The domain row the event points at
 * can: the door writes each row with `createdAt` (or `recoveredAt`) at exactly the close instant, 2026-11-30T23:59:59.999Z,
 * a moment that lies in the past and that no later write (stamped with the clock at the time of writing) can carry.
 * PERMANENT, like the refusal in scrum1083CloseEntry.ts: it reads only persisted columns, never anything the caller supplies,
 * and it does not depend on the one-time door or its registry, so it stays when they are deleted.
 * Design record: docs/adr/2026-12-02-scrum1083-november-2026-close.md.
 */
export const NOVEMBER_CLOSE_OCCURRENCE_NOT_REVERSIBLE_MESSAGE =
  "This entry was written by the November 2026 close and cannot be reversed here. A correction needs its own owner ruling. Nothing was changed.";

type EventShape = Pick<Doc<"accountingEvents">, "orgId" | "eventType" | "sourceType" | "sourceId">;
type Reader = Pick<QueryCtx, "db">;

/** The text after `prefix`, or null when the source id does not carry it. */
function after(sourceId: string, prefix: string): string | null {
  return sourceId.startsWith(prefix) && sourceId.length > prefix.length ? sourceId.slice(prefix.length) : null;
}

async function isCloseItem(ctx: Reader, event: EventShape, prefix: string): Promise<boolean> {
  const raw = after(event.sourceId, prefix);
  const itemId = raw === null ? null : ctx.db.normalizeId("payrollItems", raw);
  const item = itemId === null ? null : await ctx.db.get(itemId);
  if (!item || item.orgId !== event.orgId || item.createdAt !== SCRUM1083_CLOSE_INSTANT) return false;
  const run = await ctx.db.get(item.runId);
  return run !== null && run.orgId === event.orgId && run.createdAt === SCRUM1083_CLOSE_INSTANT;
}

/** True when the event is a payroll or advance event of the November 2026 close, decided from the rows it points at. */
export async function isNovemberCloseOccurrence(ctx: Reader, event: EventShape): Promise<boolean> {
  if (event.sourceType === "payrollItems") {
    if (event.eventType === "PAYROLL_ACCRUED") return await isCloseItem(ctx, event, "accrued_");
    if (event.eventType === "PAYROLL_PAID") return await isCloseItem(ctx, event, "paid_");
    return false;
  }
  if (event.sourceType !== "employeeAdvances") return false;
  if (event.eventType === "EMPLOYEE_ADVANCE_PAID") {
    const advanceId = ctx.db.normalizeId("employeeAdvances", event.sourceId);
    const advance = advanceId === null ? null : await ctx.db.get(advanceId);
    return advance !== null && advance.orgId === event.orgId && advance.createdAt === SCRUM1083_CLOSE_INSTANT && advance.date === SCRUM1083_CLOSE_INSTANT;
  }
  if (event.eventType === "EMPLOYEE_ADVANCE_RECOVERED") {
    const raw = after(event.sourceId, "recovery_");
    const recoveryId = raw === null ? null : ctx.db.normalizeId("employeeAdvanceRecoveries", raw);
    const recovery = recoveryId === null ? null : await ctx.db.get(recoveryId);
    return recovery !== null && recovery.orgId === event.orgId && recovery.recoveredAt === SCRUM1083_CLOSE_INSTANT;
  }
  return false;
}

/** Refuses, before any write, the reversal of a payroll or advance event the November 2026 close wrote. */
export async function assertNotNovemberCloseOccurrence(ctx: Reader, event: EventShape): Promise<void> {
  if (await isNovemberCloseOccurrence(ctx, event)) {
    throwAppError(AppErrorCode.NOVEMBER_CLOSE_OCCURRENCE_NOT_REVERSIBLE, NOVEMBER_CLOSE_OCCURRENCE_NOT_REVERSIBLE_MESSAGE);
  }
}
