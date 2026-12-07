import { z } from "zod";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * SCRUM-1082: the identity and the payload of the duplicate-opening-stock retirement event. A leaf module (no app imports) so the
 * rule, the engine hook, the three reversal refusals, the A1-undo and restore guards and the one-time targets read one definition.
 *
 * PERMANENT (stays after the one-time targets and door are deleted): the event type, this payload shape, its rule, the engine
 * proof of the envelope and the refusals. What an event of this type can be is fixed here and in the hook, not by its caller:
 * one balanced pair, Dr Opening Suspense / Cr Vehicle Inventory, for one retired vehicle. The hook proves the rest against the
 * reviewed targets, so once they are removed every posting of the type is refused.
 */
export const ESTAR_RETIRED_EVENT = "OPENING_STOCK_DUPLICATE_RETIRED";
/** A name only: no table of this name exists. */
export const ESTAR_RETIRED_SOURCE = "openingStockDuplicateRetirements";
export const ESTAR_RETIRED_VERSION = 1;

/** One key per retired vehicle: the database itself refuses a second posting. */
export function estarRetiredKey(retiredVehicleId: string): string {
  return `opening_stock_duplicate_retired_${retiredVehicleId}`;
}

const id = z.string().min(1).max(64);

export const estarRetiredPayloadSchema = z.object({
  /** The duplicate opening-stock row that leaves stock (row A). */
  retiredVehicleId: id,
  /** The acquisition row of the same physical car that stays (row B). */
  keptVehicleId: id,
  /** The SCRUM-1019 A1 correction event this retirement stands on. */
  a1EventId: id,
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  accountingDate: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict().refine((p) => p.retiredVehicleId !== p.keptVehicleId, { message: "The retired and the kept vehicle differ." });

export type EstarRetiredPayload = z.infer<typeof estarRetiredPayloadSchema>;

/** Null when the value is not a well-formed payload; callers refuse and say nothing more. */
export function parseEstarRetiredPayload(value: unknown): EstarRetiredPayload | null {
  const parsed = estarRetiredPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** True for the one event type SCRUM-1082 adds. The reversal sites refuse it by this predicate. */
export function isEstarRetiredEvent(eventType: string): boolean {
  return eventType === ESTAR_RETIRED_EVENT;
}

/** True when the retirement event is POSTED for the organisation. Reads only the event row, never the one-time targets. */
export async function hasEstarRetirement(ctx: QueryCtx | MutationCtx, orgId: Id<"organizations">): Promise<boolean> {
  const rows = await ctx.db.query("accountingEvents")
    .withIndex("by_org_event_source_version", (q) => q.eq("orgId", orgId).eq("eventType", ESTAR_RETIRED_EVENT).eq("sourceType", ESTAR_RETIRED_SOURCE))
    .take(5);
  return rows.some((row) => row.status === "POSTED");
}
