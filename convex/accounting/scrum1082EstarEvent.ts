import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import type { AppErrorData } from "../utils/errors";
import { assertDirectVehicleStatusTransition } from "../utils/vehicleStatusGuards";
import { estarRetiredKey, parseEstarRetiredPayload } from "../utils/scrum1082EstarPayload";
import type { LineSpec, RuleResult } from "./postingRules";

/**
 * SCRUM-1082: the pure rule, the three reversal refusals and the restore guard of the duplicate-opening-stock retirement event.
 * PERMANENT. Kept apart from the engine proof (scrum1082EstarRetired.ts) because postingRules.ts, the reversal doors and the vehicle
 * doors import it, and the proof reads the ledger reports, which import postingRules.
 */
const unverified = () => new ConvexError("The duplicate opening stock retirement could not be verified.");

/** The journal an event of this type posts. Pure: Dr Opening Suspense / Cr Vehicle Inventory, the credit on the retired vehicle. */
export function ruleEstarRetired(value: unknown): RuleResult {
  const payload = parseEstarRetiredPayload(value);
  if (!payload) throw unverified();
  const lines: LineSpec[] = [
    { accountSystemKey: SYSTEM_KEYS.OPENING_SUSPENSE, debitMinor: payload.amountMinor, creditMinor: 0, description: "Duplicate opening stock row retired: offsets the cash correction SCRUM-1019 A1" },
    { accountSystemKey: SYSTEM_KEYS.VEHICLE_INVENTORY, debitMinor: 0, creditMinor: payload.amountMinor, description: "Duplicate opening stock row retired", vehicleId: payload.retiredVehicleId },
  ];
  return { lines, memo: `SCRUM-1082 duplicate opening stock row retired ${payload.retiredVehicleId}`, category: "ADJUSTMENT" };
}

/** English text of the refusals; `ServerError_<code>` in lib/i18n/domains/scrum1082Errors.ts carries the Arabic. */
export const ESTAR_RETIRED_NOT_REVERSIBLE_MESSAGE =
  "The retirement of the duplicated opening stock row cannot be reversed here. A correction needs its own owner ruling. Nothing was changed.";
export const ESTAR_RETIRED_STAYS_ARCHIVED_MESSAGE =
  "This vehicle is the duplicated opening stock row that was retired from stock. It cannot be restored. Nothing was changed.";

/** This domain's own code vocabulary (AppErrorData<C> is widened, as the closing-readiness reasons do): errors.ts is at its size ceiling. */
export const EstarRetiredCode = {
  NOT_REVERSIBLE: "ESTAR_RETIRED_NOT_REVERSIBLE",
  STAYS_ARCHIVED: "ESTAR_RETIRED_VEHICLE_STAYS_ARCHIVED",
  NOT_DELETABLE: "ESTAR_RETIRED_VEHICLE_NOT_DELETABLE",
} as const;
type EstarRetiredCode = typeof EstarRetiredCode[keyof typeof EstarRetiredCode];
const refuse = (code: EstarRetiredCode, message: string): never => {
  throw new ConvexError<AppErrorData<EstarRetiredCode>>({ code, message });
};

export const ESTAR_RETIRED_NOT_DELETABLE_MESSAGE =
  "This vehicle is the duplicated opening stock row that was retired from stock. It cannot be deleted. Nothing was changed.";

export function refuseEstarRetiredReversal(): never {
  return refuse(EstarRetiredCode.NOT_REVERSIBLE, ESTAR_RETIRED_NOT_REVERSIBLE_MESSAGE);
}

/** The one check every status-change door runs: the ordinary workflow transition rules, then the retired row's restore guard. */
export async function assertStatusChangeAllowed(
  ctx: QueryCtx | MutationCtx, vehicle: Pick<Doc<"vehicles">, "_id" | "orgId" | "status">, nextStatus: string | undefined,
): Promise<void> {
  assertDirectVehicleStatusTransition(vehicle.status, nextStatus);
  await assertRetiredStaysArchived(ctx, vehicle, nextStatus);
}

/**
 * Restoring the retired row out of ARCHIVED would put the car back in stock and in the inventory value a second time. Refused at
 * every door that can change a vehicle's status, before anything is written; it reads one event row, and only when an ARCHIVED
 * vehicle is being moved to another status.
 */
export async function assertRetiredStaysArchived(
  ctx: QueryCtx | MutationCtx, vehicle: Pick<Doc<"vehicles">, "_id" | "orgId" | "status">, nextStatus: string | undefined,
): Promise<void> {
  if (vehicle.status !== "ARCHIVED" || nextStatus === undefined || nextStatus === "ARCHIVED") return;
  if (await isRetiredVehicle(ctx, vehicle)) refuse(EstarRetiredCode.STAYS_ARCHIVED, ESTAR_RETIRED_STAYS_ARCHIVED_MESSAGE);
}

/** True when the vehicle is the row the retirement event retired: one indexed read of its idempotency key. */
async function isRetiredVehicle(ctx: QueryCtx | MutationCtx, vehicle: Pick<Doc<"vehicles">, "_id" | "orgId">): Promise<boolean> {
  const event = await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", vehicle.orgId).eq("idempotencyKey", estarRetiredKey(String(vehicle._id)))).first();
  return event !== null && event.status === "POSTED";
}

/**
 * Deleting the retired row (a soft delete hides it from the opening allocation readback, which then reports its record as unavailable)
 * is refused at both row-level vehicle delete doors (vehicles.softDelete through assertVehicleDeletionAllowed, and adminData.adminHardDelete). Deleting a whole organisation
 * (adminOrgs) removes every row of it and is not a row-level door.
 */
export async function assertRetiredNotDeleted(ctx: QueryCtx | MutationCtx, vehicle: Pick<Doc<"vehicles">, "_id" | "orgId">): Promise<void> {
  if (await isRetiredVehicle(ctx, vehicle)) refuse(EstarRetiredCode.NOT_DELETABLE, ESTAR_RETIRED_NOT_DELETABLE_MESSAGE);
}
