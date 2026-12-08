import { z } from "zod";

/**
 * SCRUM-1057: the constants and payload of a manual journal posted through the posting engine. A leaf module on
 * purpose: the rule, the engine hook, the approval door and the outbox ingress all need it and none may import the
 * others.
 */
export const MANUAL_JOURNAL_EVENT = "MANUAL_JOURNAL_POSTED";
export const MANUAL_JOURNAL_SOURCE = "manual";
export const MANUAL_JOURNAL_VERSION = 1;
/** SCRUM-1057 3a (H2): the most lines one manual journal may have; refused by `resolveManualJournalCurrency` at create, approve and the engine hook. */
export const MANUAL_JOURNAL_MAX_LINES = 100;

/** The one idempotency key a draft may post under: derived from the draft id, never chosen by the caller. */
export function manualJournalKey(draftId: string): string {
  return `manual_journal_${draftId}`;
}

const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const manualJournalPayloadLine = z.object({
  accountId: z.string().min(1),
  bankAccountId: z.string().min(1).optional(),
  debitMinor: minor,
  creditMinor: minor,
  description: z.string().optional(),
}).strict();

export const manualJournalPayload = z.object({
  draftId: z.string().min(1),
  memo: z.string(),
  lines: z.array(manualJournalPayloadLine).min(2),
}).strict();

export type ManualJournalPayload = z.infer<typeof manualJournalPayload>;

/** The payload of a stored draft, copying exactly what the draft holds (absent stays absent). */
export function manualJournalPayloadOf(draft: {
  _id: string;
  memo: string;
  lines: ReadonlyArray<{ accountId: string; bankAccountId?: string; debitMinor: number; creditMinor: number; description?: string }>;
}): ManualJournalPayload {
  return {
    draftId: draft._id,
    memo: draft.memo,
    lines: draft.lines.map((line) => ({
      accountId: line.accountId,
      ...(line.bankAccountId !== undefined ? { bankAccountId: line.bankAccountId } : {}),
      debitMinor: line.debitMinor,
      creditMinor: line.creditMinor,
      ...(line.description !== undefined ? { description: line.description } : {}),
    })),
  };
}
