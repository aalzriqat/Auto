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

export const preSystemPayload = z.object({
  recognitionId: z.string().min(1),
  openingDraftId: z.string().min(1),
  salesMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  costMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

/** Whole positive minor-unit figures with sales above cost of sales (a loss is out of scope), or null. Returns the margin. */
export function validPreSystemMargin(salesMinor: number, costMinor: number): number | null {
  if (!Number.isSafeInteger(salesMinor) || !Number.isSafeInteger(costMinor) || salesMinor <= 0 || costMinor <= 0 || costMinor >= salesMinor) return null;
  return salesMinor - costMinor;
}
