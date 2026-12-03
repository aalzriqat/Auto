import { z } from "zod";

/**
 * SCRUM-1083: the identity and the payload of the opening-payable increase event. A leaf module (no app imports) so the
 * rule, the engine hook, the reversal refusal, the basis reader and the one-time item lookup read one definition.
 *
 * PERMANENT: the event type, this payload, its rule, the engine proof, the proof reader (stored events only) and the
 * reversal refusal stay after the one-time item and door are deleted. It raises ONE existing opening supplier-payable
 * row above its opening allocation by a verified amount, Dr Retained Earnings / Cr the row's own control account. There is
 * no table of its own: the proof is the stored accounting event, its journal and its lines.
 */
export const OPENING_PAYABLE_INCREASE_EVENT = "OPENING_PAYABLE_INCREASED";
/** A name only: no table of this name exists. */
export const OPENING_PAYABLE_INCREASE_SOURCE = "openingPayableIncreases";
export const OPENING_PAYABLE_INCREASE_VERSION = 1;

/** One key per payable: the database itself refuses a second increase of the same row. */
export function openingPayableIncreaseKey(payableId: string): string {
  return `opening_payable_increase_${payableId}`;
}

export const openingPayableIncreasePayloadSchema = z.object({
  itemId: z.string().regex(/^E[0-9]{1,2}$/),
  payableId: z.string().min(1),
  openingDraftId: z.string().min(1),
  openingRowKey: z.string().min(1),
  increaseMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

export type OpeningPayableIncreasePayload = z.infer<typeof openingPayableIncreasePayloadSchema>;

/** Null when the value is not a well-formed increase payload; callers refuse and say nothing more. */
export function parseOpeningPayableIncreasePayload(value: unknown): OpeningPayableIncreasePayload | null {
  const parsed = openingPayableIncreasePayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
