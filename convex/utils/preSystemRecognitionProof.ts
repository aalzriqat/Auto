import { z } from "zod";

/**
 * SCRUM-997: the constants and payload of "sales and cost of sales recognised for the days before the system started".
 * A leaf module on purpose: the posting rule, the engine hook and the command all need it and none may import the others.
 */
export const PRE_SYSTEM_EVENT = "OPENING_PRE_SYSTEM_RESULT_RECOGNISED";
export const PRE_SYSTEM_UNDO_EVENT = "OPENING_PRE_SYSTEM_RESULT_UNDONE";
export const PRE_SYSTEM_SOURCE = "openingPreSystemRecognitions";
export const PRE_SYSTEM_VERSION = 1;
export const PRE_SYSTEM_REASON_MAX = 500;
/** `.take(n)` gives no signal that more rows exist, so a bounded read that returns this many is treated as unprovable. */
export const PRE_SYSTEM_READ_BOUND = 500;

export function preSystemKey(recognitionId: string): string {
  return `opening_pre_system_recognition_${recognitionId}`;
}

export function preSystemUndoKey(recognitionId: string): string {
  return `opening_pre_system_recognition_undo_${recognitionId}`;
}

const wholeMinor = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** A recognition carries sales-and-cost or a net result, never both and never neither. */
export const preSystemPayload = z.object({
  recognitionId: z.string().min(1),
  openingDraftId: z.string().min(1),
  salesMinor: wholeMinor.optional(),
  costMinor: wholeMinor.optional(),
  netResultMinor: wholeMinor.optional(),
}).strict().superRefine((value, ctx) => {
  if (preSystemResult(value) === null) ctx.addIssue({ code: "custom", message: "exactly one of sales-and-cost or net result" });
});

/** Whole positive minor-unit figures with sales above cost of sales (a loss is out of scope), or null. Returns the margin. */
export function validPreSystemMargin(salesMinor: number, costMinor: number): number | null {
  if (!Number.isSafeInteger(salesMinor) || !Number.isSafeInteger(costMinor) || salesMinor <= 0 || costMinor <= 0 || costMinor >= salesMinor) return null;
  return salesMinor - costMinor;
}

export type PreSystemResult = { mode: "SALES_AND_COST" | "NET_ONLY"; marginMinor: number };

/**
 * The one valid shape of a recognition's figures, or null: either sales and cost (both whole, sales above cost) with no
 * net result, or a positive whole net result with neither sales nor cost. The margin is what the opening's credit to 3100
 * is charged for: sales minus cost, or the net result itself.
 */
export function preSystemResult(figures: { salesMinor?: number | null; costMinor?: number | null; netResultMinor?: number | null }): PreSystemResult | null {
  const sales = figures.salesMinor ?? undefined;
  const cost = figures.costMinor ?? undefined;
  const net = figures.netResultMinor ?? undefined;
  if (net !== undefined) {
    if (sales !== undefined || cost !== undefined || !Number.isSafeInteger(net) || net <= 0) return null;
    return { mode: "NET_ONLY", marginMinor: net };
  }
  if (sales === undefined || cost === undefined) return null;
  const margin = validPreSystemMargin(sales, cost);
  return margin === null ? null : { mode: "SALES_AND_COST", marginMinor: margin };
}
