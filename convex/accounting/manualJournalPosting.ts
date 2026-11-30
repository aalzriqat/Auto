import { ConvexError } from "convex/values";
import {
  MANUAL_JOURNAL_EVENT, manualJournalPayload,
} from "../utils/manualJournalPayload";
import type { LineSpec, RuleResult } from "./postingRules";

export { MANUAL_JOURNAL_EVENT } from "../utils/manualJournalPayload";

const unverified = () => new ConvexError("The manual journal could not be verified. Nothing was posted.");

/** The posting rule: the lines are exactly the payload's, addressed by account id. The hook proves the payload first. */
export function ruleManualJournalPosted(value: unknown): RuleResult {
  const parsed = manualJournalPayload.safeParse(value);
  if (!parsed.success) throw unverified();
  const lines: LineSpec[] = parsed.data.lines.map((line) => ({
    accountId: line.accountId,
    debitMinor: line.debitMinor,
    creditMinor: line.creditMinor,
    ...(line.description !== undefined ? { description: line.description } : {}),
    ...(line.bankAccountId !== undefined ? { bankAccountId: line.bankAccountId } : {}),
  }));
  return { lines, memo: parsed.data.memo, category: "MANUAL" };
}

/**
 * The outbox is not an ingress for this event: it is only ever posted synchronously by approval, so a queued copy
 * could later post what nobody approved. Returns the refusal text, or null for any other event type.
 */
export function manualJournalQueueRefusal(eventType: string): string | null {
  return eventType === MANUAL_JOURNAL_EVENT
    ? "A manual journal cannot be queued. It is posted only when a second person approves its draft."
    : null;
}
