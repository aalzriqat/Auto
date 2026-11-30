/** Shapes of the cash receipts and payments report (SCRUM-1045): `returns` validators and result types. */
import { v, type Infer } from "convex/values";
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

/** Statement view (SCRUM-1045 comment 26466): ready-made figures per account and for all, so the screen sums nothing. */
export const statementRowValidator = v.object({
  /** "cash", the bank account id, or "bankSide" (the bank side as a whole, withheld; never selectable). */
  key: v.string(),
  kind: v.union(v.literal("cash"), v.literal("bank"), v.literal("bankSide")),
  bankAccountId: v.optional(v.id("bankAccounts")),
  /** The stored bank name; absent for cash and the bank side (the screen translates those from `kind`). */
  name: v.optional(v.string()),
  active: v.boolean(), deleted: v.boolean(),
  /** True when another listed bank has the same stored name (names are not unique). */
  duplicateName: v.boolean(),
  status: v.union(v.literal("OK"), v.literal("WITHHELD")),
  reason: v.optional(reasonValidator),
  unattributed: v.optional(v.object({ count: v.number(), firstDate: v.union(v.number(), v.null()) })),
  openingMinor: v.optional(v.number()), inMinor: v.optional(v.number()),
  outMinor: v.optional(v.number()), closingMinor: v.optional(v.number()),
});
export const statementTotalValidator = v.object({
  openingMinor: v.number(), inMinor: v.number(), outMinor: v.number(), closingMinor: v.number(),
  transfersInMinor: v.number(), transfersOutMinor: v.number(),
});
export const statementLineValidator = v.object({
  lineId: v.id("journalLines"), journalEntryId: v.id("journalEntries"), date: v.number(), description: v.string(),
  family: v.string(), accountKey: v.string(), amountMinor: v.number(), reversal: v.boolean(), transfer: v.boolean(),
});
export const statementSideValidator = v.object({
  lines: v.array(statementLineValidator),
  /** totalMinor, count and restricted exist exactly when the view's total does; they include restricted lines. */
  totalMinor: v.optional(v.number()), count: v.optional(v.number()),
  restricted: v.optional(v.object({ amountMinor: v.number(), count: v.number() })),
});
export const statementViewValidator = v.object({
  key: v.string(), kind: v.union(v.literal("all"), v.literal("cash"), v.literal("bank")),
  bankAccountId: v.optional(v.id("bankAccounts")), name: v.optional(v.string()),
  active: v.optional(v.boolean()), deleted: v.optional(v.boolean()), duplicateName: v.optional(v.boolean()),
  rows: v.array(statementRowValidator),
  total: v.optional(statementTotalValidator), totalWithheldReason: v.optional(reasonValidator),
  receipts: statementSideValidator, payments: statementSideValidator,
});

export const reportValidator = v.object({
  status: v.union(v.literal("OK"), v.literal("WITHHELD")),
  reason: v.optional(v.union(reasonValidator, v.literal("RESET_IN_PROGRESS"), v.literal("UNAVAILABLE"))),
  currency: v.string(), fromDate: v.number(), toDate: v.number(), generatedAt: v.number(),
  basis: v.literal("UTC_LEDGER_POSTED"),
  notYetPosted: v.object({ count: v.number(), atLeast: v.boolean() }),
  accounts: v.array(accountValidator),
  combined: v.optional(combinedValidator),
  /** One view for all accounts, then one per account in `accounts` order (cash first). Absent when the whole report is withheld. */
  statements: v.optional(v.array(statementViewValidator)),
});

export type Line = Doc<"journalLines">;
export type Group = { family: string; inMinor: number; outMinor: number; count: number; restricted: boolean };
export type ShownLine = {
  lineId: Id<"journalLines">; journalEntryId: Id<"journalEntries">; date: number; family: string;
  description: string; inMinor: number; outMinor: number; reversal: boolean; transfer: boolean;
};
/** One journal line of an OK account as the statement lists need it. Internal: stripped before the result leaves the query. */
export type FeedLine = {
  lineId: Id<"journalLines">; journalEntryId: Id<"journalEntries">; journalNumber: string; lineNumber: number; date: number;
  description: string; family: string; reversal: boolean; transfer: boolean; debitMinor: number; creditMinor: number; restricted: boolean;
};
export type StatementView = Infer<typeof statementViewValidator>;
export type AccountResult = {
  /** Internal feed for the statement views; never returned (see publicAccount). */
  feed?: FeedLine[];
  kind: "cash" | "bank"; bankAccountId?: Id<"bankAccounts">; name: string; active: boolean; deleted: boolean;
  status: "OK" | "WITHHELD"; reason?: Reason; unattributed?: { count: number; firstDate: number | null };
  openingMinor?: number; closingMinor?: number; inMinor?: number; outMinor?: number;
  transfersInMinor?: number; transfersOutMinor?: number; groups: Group[]; lines: ShownLine[];
};
export type Classified = { family: string; transfer: boolean; reversal: boolean; memo: string; journalNumber: string };
export type Viewer = { payroll: boolean; commissions: boolean };
