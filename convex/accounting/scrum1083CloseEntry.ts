import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import { AppErrorCode, throwAppError } from "../utils/errors";
import { checkPostingAllowed } from "../utils/postingPeriod";
import { closeEntryFor } from "../utils/scrum1083CloseEntries";
import { SCRUM1083_CURRENCY } from "../utils/scrum1083Targets";
import {
  closeEntryKey, parseCloseEntryPayload, SCRUM1083_CLOSE_SOURCE, SCRUM1083_CLOSE_VERSION, type CloseEntryPayload,
} from "../utils/scrum1083CloseEntryPayload";
import type { LineSpec, RuleResult } from "./postingRules";

/**
 * SCRUM-1083: the November 2026 close-entry event. PERMANENT: the event type, its rule, the engine proof and the reversal
 * refusal stay after the one-time registry and door are deleted (the registry is then empty to the hook, which refuses
 * every posting). Design record: docs/adr/2026-12-02-scrum1083-november-2026-close.md.
 */
export { SCRUM1083_CLOSE_EVENT, SCRUM1083_CLOSE_SOURCE } from "../utils/scrum1083CloseEntryPayload";

const unverified = () => new ConvexError("The November close entry could not be verified.");

/** English text of the refusal; `ServerError_NOVEMBER_CLOSE_NOT_REVERSIBLE` in lib/i18n/domains/scrum1083Errors.ts carries the Arabic. */
export const NOVEMBER_CLOSE_NOT_REVERSIBLE_MESSAGE =
  "An entry of the November 2026 close cannot be reversed here. A correction needs its own owner ruling. Nothing was changed.";

export function refuseNovemberCloseReversal(): never {
  return throwAppError(AppErrorCode.NOVEMBER_CLOSE_NOT_REVERSIBLE, NOVEMBER_CLOSE_NOT_REVERSIBLE_MESSAGE);
}

/** The journal an event of this type posts. Pure: the payload's lines, exactly as written, on the named system accounts. */
export function ruleCloseEntry(value: unknown): RuleResult {
  const payload = parseCloseEntryPayload(value);
  if (!payload) throw unverified();
  const lines: LineSpec[] = payload.lines.map((line) => ({
    accountSystemKey: SYSTEM_KEYS[line.account],
    debitMinor: line.side === "DEBIT" ? line.amountMinor : 0,
    creditMinor: line.side === "CREDIT" ? line.amountMinor : 0,
    description: line.description,
  }));
  return { lines, memo: `SCRUM-1083 November 2026 close entry ${payload.entryId}`, category: "ADJUSTMENT" };
}

/**
 * Engine-side proof, called from `postAccountingEvent` for this event type only, after the replay check. The envelope
 * (source, version, key, source id, date) is checked first; the entry is proved against the reviewed registry (the payload
 * must equal a registry row exactly, for the pinned organisation); the date must fall in an open period.
 */
export async function requireCloseEntryPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const payload: CloseEntryPayload | null = parseCloseEntryPayload(command.payload);
  if (!payload || command.sourceType !== SCRUM1083_CLOSE_SOURCE) throw unverified();
  if (command.eventVersion !== SCRUM1083_CLOSE_VERSION || command.idempotencyKey !== closeEntryKey(payload.entryId) ||
      command.sourceId !== payload.entryId || command.accountingDate !== payload.accountingDate) throw unverified();
  // The reviewed registry names the entry; once the one-time module is removed this refuses every posting.
  if (closeEntryFor(command.orgId, payload) === null || command.currency.toUpperCase() !== SCRUM1083_CURRENCY) throw unverified();
  if (!(await checkPostingAllowed(ctx, command.orgId, payload.accountingDate)).ok) throw unverified();
}
