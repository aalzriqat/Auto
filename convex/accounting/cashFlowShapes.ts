/** Shapes of the cash receipts and payments report (SCRUM-1045): `returns` validators and result types. */
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
export type Reason = "OVER_LIMIT" | "PROOF_TOO_LARGE" | "UNATTRIBUTED_GL_ACTIVITY" | "BALANCE_HISTORY_INCOMPLETE" |
  "CASH_ACCOUNT_AMBIGUOUS" | "BANK_ACCOUNT_AMBIGUOUS" | "NOT_RECONCILED" | "ACCOUNT_WITHHELD";
export const reasonValidator = v.union(
  v.literal("OVER_LIMIT"), v.literal("PROOF_TOO_LARGE"), v.literal("UNATTRIBUTED_GL_ACTIVITY"),
  v.literal("BALANCE_HISTORY_INCOMPLETE"), v.literal("CASH_ACCOUNT_AMBIGUOUS"), v.literal("BANK_ACCOUNT_AMBIGUOUS"),
  v.literal("NOT_RECONCILED"), v.literal("ACCOUNT_WITHHELD"),
);

export const groupValidator = v.object({
  family: v.string(), inMinor: v.number(), outMinor: v.number(), count: v.number(),
  /** True when the caller lacks the payroll/commission permission: totals only, no lines. */
  restricted: v.boolean(),
});
export const lineValidator = v.object({
  lineId: v.id("journalLines"), journalEntryId: v.id("journalEntries"), date: v.number(), family: v.string(),
  description: v.string(), inMinor: v.number(), outMinor: v.number(), reversal: v.boolean(), transfer: v.boolean(),
});
export const accountValidator = v.object({
  kind: v.union(v.literal("cash"), v.literal("bank")),
  bankAccountId: v.optional(v.id("bankAccounts")),
  name: v.string(), active: v.boolean(), deleted: v.boolean(),
  status: v.union(v.literal("OK"), v.literal("WITHHELD")),
  reason: v.optional(reasonValidator),
  unattributed: v.optional(v.object({ count: v.number(), firstDate: v.union(v.number(), v.null()) })),
  openingMinor: v.optional(v.number()), closingMinor: v.optional(v.number()),
  inMinor: v.optional(v.number()), outMinor: v.optional(v.number()),
  transfersInMinor: v.optional(v.number()), transfersOutMinor: v.optional(v.number()),
  groups: v.array(groupValidator), lines: v.array(lineValidator),
});
export const combinedValidator = v.object({
  status: v.union(v.literal("OK"), v.literal("WITHHELD")),
  reason: v.optional(reasonValidator),
  openingMinor: v.optional(v.number()), closingMinor: v.optional(v.number()),
  inMinor: v.optional(v.number()), outMinor: v.optional(v.number()),
  transfersInMinor: v.optional(v.number()), transfersOutMinor: v.optional(v.number()),
  transfersNetMinor: v.optional(v.number()),
  groups: v.array(groupValidator),
});
export const reportValidator = v.object({
  status: v.union(v.literal("OK"), v.literal("WITHHELD")),
  reason: v.optional(v.union(reasonValidator, v.literal("RESET_IN_PROGRESS"), v.literal("UNAVAILABLE"))),
  currency: v.string(), fromDate: v.number(), toDate: v.number(), generatedAt: v.number(),
  basis: v.literal("UTC_LEDGER_POSTED"),
  notYetPosted: v.object({ count: v.number(), atLeast: v.boolean() }),
  accounts: v.array(accountValidator),
  combined: v.optional(combinedValidator),
});

export type Line = Doc<"journalLines">;
export type Group = { family: string; inMinor: number; outMinor: number; count: number; restricted: boolean };
export type ShownLine = {
  lineId: Id<"journalLines">; journalEntryId: Id<"journalEntries">; date: number; family: string;
  description: string; inMinor: number; outMinor: number; reversal: boolean; transfer: boolean;
};
export type AccountResult = {
  kind: "cash" | "bank"; bankAccountId?: Id<"bankAccounts">; name: string; active: boolean; deleted: boolean;
  status: "OK" | "WITHHELD"; reason?: Reason; unattributed?: { count: number; firstDate: number | null };
  openingMinor?: number; closingMinor?: number; inMinor?: number; outMinor?: number;
  transfersInMinor?: number; transfersOutMinor?: number; groups: Group[]; lines: ShownLine[];
};
export type Classified = { family: string; transfer: boolean; reversal: boolean; memo: string };
export type Viewer = { payroll: boolean; commissions: boolean };
