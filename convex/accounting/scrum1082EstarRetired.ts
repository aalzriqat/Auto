import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ESTAR_RETIRED_SOURCE, ESTAR_RETIRED_VERSION, estarRetiredKey, parseEstarRetiredPayload } from "../utils/scrum1082EstarPayload";
import { estarProblems } from "../utils/scrum1082Inspection";
import { SCRUM1082_CURRENCY, SCRUM1082_TARGETS } from "../utils/scrum1082Targets";

/**
 * SCRUM-1082: the duplicate-opening-stock retirement event. PERMANENT: the event type, its rule, the engine proof, the three
 * reversal refusals and the two guards (scrum1082EstarEvent.ts) stay after the one-time targets and door are deleted (the targets are then empty to
 * the hook, which refuses every posting). Design record: docs/adr/2026-12-07-scrum1082-estar-duplicate-opening-retired.md.
 */
export { ESTAR_RETIRED_EVENT, ESTAR_RETIRED_SOURCE } from "../utils/scrum1082EstarPayload";

const unverified = () => new ConvexError("The duplicate opening stock retirement could not be verified.");

/**
 * Engine-side proof, called from `postAccountingEvent` for this event type only, after the replay check. The envelope (source,
 * version, key, source id, date, currency) is checked first; then the payload must equal the one reviewed target of the pinned
 * organisation, and every pinned fact of the ledger and of both rows must still hold (cheap balance checks; the whole tie-out is
 * the door's plan). Once the one-time targets are removed this refuses every posting.
 */
export async function requireEstarRetiredPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const payload = parseEstarRetiredPayload(command.payload);
  if (!payload || command.sourceType !== ESTAR_RETIRED_SOURCE || command.eventVersion !== ESTAR_RETIRED_VERSION) throw unverified();
  if (command.idempotencyKey !== estarRetiredKey(payload.retiredVehicleId) || command.sourceId !== payload.retiredVehicleId ||
      command.accountingDate !== payload.accountingDate || command.currency.toUpperCase() !== SCRUM1082_CURRENCY) throw unverified();
  const target = SCRUM1082_TARGETS;
  if (payload.retiredVehicleId !== target.retired.vehicleId || payload.keptVehicleId !== target.kept.vehicleId || payload.a1EventId !== target.a1.eventId ||
      payload.amountMinor !== target.amountMinor || payload.accountingDate !== target.accountingDate) throw unverified();
  if ((await estarProblems(ctx, command.orgId, "before")).length > 0) throw unverified();
}
