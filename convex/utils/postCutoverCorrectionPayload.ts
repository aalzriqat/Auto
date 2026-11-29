import { z } from "zod";

/**
 * SCRUM-1019: the identity and the payload of the post-cutover correction event. A leaf module (no app imports) so the
 * rule, the engine hook, the reversal guard and the one-time registry can all read the same definitions without an
 * import cycle.
 *
 * The payload carries everything the rule needs, so the rule never reads the database and the event can be reversed
 * (refused) or guarded from stored events alone: the item id, the direction, the two-line journal and, for an offset,
 * the original event with its cash side and amount.
 */
export const POST_CUTOVER_EVENT = "POST_CUTOVER_CORRECTION";
export const POST_CUTOVER_SOURCE = "postCutoverCorrections";
export const POST_CUTOVER_APPLY_VERSION = 1;
export const POST_CUTOVER_UNDO_VERSION = 2;

export type CorrectionDirection = "apply" | "undo";

/** One key per item and direction: the database itself refuses a second posting of either. */
export function correctionEventKey(itemId: string, direction: CorrectionDirection): string {
  return `post_cutover_correction_${itemId}_${direction}`;
}

export function correctionVersion(direction: CorrectionDirection): number {
  return direction === "apply" ? POST_CUTOVER_APPLY_VERSION : POST_CUTOVER_UNDO_VERSION;
}

/** The description an undo's lines carry: the apply's text, marked. The rule and the read-back both use this. */
export function correctionLineDescription(description: string, direction: CorrectionDirection): string {
  return direction === "undo" ? `Undo: ${description}` : description;
}

/**
 * The only accounts a correction may touch. Cash on hand is on every item; the bank control account is deliberately
 * absent, so a correction can never move a bank aggregate.
 */
export const CORRECTION_CASH_KEY = "CASH_ON_HAND";
export const CORRECTION_COUNTER_KEYS = [
  "OPENING_SUSPENSE", "THIRD_PARTY_FUNDS_HELD", "LOANS_FROM_INDIVIDUALS", "SALES_CONSIDERATION_REDUCTIONS",
] as const;
export type CorrectionCounterKey = typeof CORRECTION_COUNTER_KEYS[number];

const amount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const correctionLineSchema = z.object({
  account: z.enum([CORRECTION_CASH_KEY, ...CORRECTION_COUNTER_KEYS]),
  side: z.enum(["DEBIT", "CREDIT"]),
  amountMinor: amount,
  description: z.string().min(1).max(300),
  financeCompanyId: z.string().min(1).optional(),
}).strict();

export const correctionPayloadSchema = z.object({
  itemId: z.string().regex(/^[A-C][0-9]{1,2}$/),
  direction: z.enum(["apply", "undo"]),
  lines: z.tuple([correctionLineSchema, correctionLineSchema]),
  originalEventId: z.string().min(1).optional(),
  originalCashSide: z.enum(["DEBIT", "CREDIT"]).optional(),
  originalCashAmountMinor: amount.optional(),
  /** An item that stands on an already-posted event (a C item on its finance-company forward) names it, so that event cannot be reversed while the item is applied. */
  standsOnEventId: z.string().min(1).optional(),
}).strict().refine(
  (p) => (p.originalEventId === undefined) === (p.originalCashSide === undefined) &&
    (p.originalEventId === undefined) === (p.originalCashAmountMinor === undefined),
  { message: "An offset names its original event, cash side and cash amount together." },
);

export type CorrectionLine = z.infer<typeof correctionLineSchema>;
export type CorrectionPayload = z.infer<typeof correctionPayloadSchema>;

/** The offset's original event id, or the item id for an item that offsets nothing: the event's `sourceId`. */
export function correctionSourceId(p: Pick<CorrectionPayload, "itemId" | "originalEventId">): string {
  return p.originalEventId ?? p.itemId;
}

/** Null when the value is not a well-formed correction payload; callers refuse and say nothing more. */
export function parseCorrectionPayload(value: unknown): CorrectionPayload | null {
  const parsed = correctionPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
