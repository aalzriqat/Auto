import { z } from "zod";
import { OPENING_PAYABLE_INCREASE_EVENT } from "./openingPayableIncreasePayload";

/**
 * SCRUM-1083: the identity and the payload of the November 2026 close-entry event. A leaf module (no app imports) so the
 * rule, the engine hook, the two reversal refusals and the one-time registry read one definition without an import cycle.
 *
 * PERMANENT (stays after the one-time registry and door are deleted): the event type, this payload shape, its rule, the
 * engine proof of the envelope, and the reversal refusal. What an event of this type can be is fixed here and in the
 * hook, not by its caller: two to four lines on a short list of system accounts, balanced, positive, dated. The hook
 * proves the rest against the reviewed registry, so once the registry is removed every posting of the type is refused.
 */
export const SCRUM1083_CLOSE_EVENT = "SCRUM1083_CLOSE_ENTRY";
/** A name only: no table of this name exists. */
export const SCRUM1083_CLOSE_SOURCE = "scrum1083CloseEntries";
export const SCRUM1083_CLOSE_VERSION = 1;
/**
 * 2026-11-30T23:59:59.999Z: the one instant every row the close writes carries as its creation time. It lies in the past, so
 * no later write can carry it; the reversal refusal of the close's payroll and advance events identifies them by it. Must equal
 * SCRUM1083_PAID_AT of the one-time targets (a test pins that), and stays when those are deleted.
 */
export const SCRUM1083_CLOSE_INSTANT = 1796083199999;

/** One key per entry: the database itself refuses a second posting. */
export function closeEntryKey(entryId: string): string {
  return `scrum1083_close_entry_${entryId}`;
}

/**
 * The only accounts a close entry may touch. The bank control account, partner accounts, payables and every other
 * account are deliberately absent. 1910 is reachable by key only: its definition is not in DEFAULT_CHART.
 */
export const CLOSE_ENTRY_ACCOUNT_KEYS = [
  "COMMISSION_PAYABLE", "COMMISSION_EXPENSE", "RETAINED_EARNINGS", "CASH_ON_HAND", "GENERAL_EXPENSE",
  "MISCELLANEOUS_INCOME", "UNEXPLAINED_CLOSE_DIFFERENCE",
] as const;
export type CloseEntryAccountKey = typeof CLOSE_ENTRY_ACCOUNT_KEYS[number];

const amount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const closeEntryLineSchema = z.object({
  account: z.enum(CLOSE_ENTRY_ACCOUNT_KEYS),
  side: z.enum(["DEBIT", "CREDIT"]),
  amountMinor: amount,
  description: z.string().min(1).max(300),
}).strict();

export type CloseEntryLine = z.infer<typeof closeEntryLineSchema>;

/** Null when the lines balance (equal debits and credits, at least one of each), else the reason. Pure. */
export function closeEntryLinesProblem(lines: ReadonlyArray<Pick<CloseEntryLine, "side" | "amountMinor">>): string | null {
  const debit = lines.filter((line) => line.side === "DEBIT").reduce((sum, line) => sum + line.amountMinor, 0);
  const credit = lines.filter((line) => line.side === "CREDIT").reduce((sum, line) => sum + line.amountMinor, 0);
  if (debit === 0 || credit === 0) return "A close entry needs a debit and a credit.";
  return debit === credit ? null : "The debits and credits of a close entry must be equal.";
}

export const closeEntryPayloadSchema = z.object({
  entryId: z.string().regex(/^E[0-9]{1,2}$/),
  accountingDate: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  lines: z.array(closeEntryLineSchema).min(2).max(4),
}).strict().refine((p) => closeEntryLinesProblem(p.lines) === null, { message: "The lines must balance." })
  .refine((p) => new Set(p.lines.map((line) => `${line.account}/${line.side}`)).size === p.lines.length, { message: "A line repeats an account and side." });

export type CloseEntryPayload = z.infer<typeof closeEntryPayloadSchema>;

/** Null when the value is not a well-formed close-entry payload; callers refuse and say nothing more. */
export function parseCloseEntryPayload(value: unknown): CloseEntryPayload | null {
  const parsed = closeEntryPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** True for every event type SCRUM-1083 adds. The two reversal sites refuse these by this one predicate. */
export function isScrum1083Event(eventType: string): boolean {
  return eventType === SCRUM1083_CLOSE_EVENT || eventType === OPENING_PAYABLE_INCREASE_EVENT;
}
