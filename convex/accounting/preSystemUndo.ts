import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { SYSTEM_KEYS } from "../utils/defaultChart";
import {
  PRE_SYSTEM_READ_BOUND, PRE_SYSTEM_SOURCE, PRE_SYSTEM_VERSION, preSystemPayload, preSystemResult, preSystemUndoKey,
} from "../utils/preSystemRecognitionProof";
import type { RuleResult } from "./postingRules";

export { PRE_SYSTEM_UNDO_EVENT, preSystemUndoKey } from "../utils/preSystemRecognitionProof";

/**
 * SCRUM-997 PR B: the undo of an approved recognition is its mirror, posted once through the posting engine at the same
 * accounting date: Cr Retained Earnings (3100) margin, Cr Cost of Sales Before System Start cost, Dr Sales Before System
 * Start sales. A net-only recognition's mirror has two lines: Dr Net Result of Deals Before System Start (4191), Cr Retained
 * Earnings (3100). The recognition's own journal is never edited or reversed; both stay in the ledger.
 */
export function rulePreSystemUndone(value: unknown): RuleResult {
  const parsed = preSystemPayload.safeParse(value);
  const result = parsed.success ? preSystemResult(parsed.data) : null;
  if (!parsed.success || result === null) throw new ConvexError("The undo could not be verified.");
  const { marginMinor: margin } = result;
  if (result.mode === "NET_ONLY") {
    return {
      lines: [
        { accountSystemKey: SYSTEM_KEYS.PRE_SYSTEM_NET_RESULT, debitMinor: margin, creditMinor: 0, description: "Undo of net result of deals before system start" },
        { accountSystemKey: SYSTEM_KEYS.RETAINED_EARNINGS, debitMinor: 0, creditMinor: margin, description: "Undo of net result carried in the opening entry" },
      ],
      memo: "Undo of net result of deals before the system started",
      category: "ADJUSTMENT",
    };
  }
  return {
    lines: [
      { accountSystemKey: SYSTEM_KEYS.PRE_SYSTEM_SALES, debitMinor: parsed.data.salesMinor ?? 0, creditMinor: 0, description: "Undo of sales before system start" },
      { accountSystemKey: SYSTEM_KEYS.PRE_SYSTEM_COST_OF_SALES, debitMinor: 0, creditMinor: parsed.data.costMinor ?? 0, description: "Undo of cost of sales before system start" },
      { accountSystemKey: SYSTEM_KEYS.RETAINED_EARNINGS, debitMinor: 0, creditMinor: margin, description: "Undo of margin carried in the opening entry" },
    ],
    memo: "Undo of sales and cost of sales before the system started",
    category: "ADJUSTMENT",
  };
}

/** Which system account each line of the recognition's own journal must sit on, with the side and amount it must carry. */
async function systemAccountIds(ctx: MutationCtx, orgId: Id<"organizations">, systemKey: string): Promise<Set<Id<"chartOfAccounts">>> {
  const rows = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", orgId).eq("systemKey", systemKey)).take(PRE_SYSTEM_READ_BOUND);
  return new Set(rows.map((row) => row._id));
}

/**
 * Engine-side proof, called from `postAccountingEvent` for the undo event only. Whatever the caller sent, the posting must
 * equal the stored undo request AND the recognition's own posted journal (three lines, accounts, amounts, date), so no
 * internal caller can post another amount, date or direction.
 */
export async function requirePreSystemUndoPosting(
  ctx: MutationCtx,
  command: {
    orgId: Id<"organizations">; currency: string; sourceType: string; sourceId: string; eventVersion: number;
    accountingDate: number; idempotencyKey: string; payload: unknown;
  },
): Promise<void> {
  const unverified = () => new ConvexError("The undo could not be verified.");
  if (command.sourceType !== PRE_SYSTEM_SOURCE || command.eventVersion !== PRE_SYSTEM_VERSION) throw unverified();
  const parsed = preSystemPayload.safeParse(command.payload);
  if (!parsed.success) throw unverified();
  const payload = parsed.data;
  const rowId = ctx.db.normalizeId("openingPreSystemRecognitions", payload.recognitionId);
  if (!rowId || command.sourceId !== payload.recognitionId || command.idempotencyKey !== preSystemUndoKey(payload.recognitionId)) throw unverified();
  const row = await ctx.db.get(rowId);
  if (!row || row.orgId !== command.orgId || row.status !== "UNDO_PENDING" || !row.journalEntryId || String(row.openingDraftId) !== payload.openingDraftId ||
      row.salesMinor !== payload.salesMinor || row.costMinor !== payload.costMinor || row.netResultMinor !== payload.netResultMinor) throw unverified();
  const result = preSystemResult(row);
  const margin = result?.marginMinor ?? null;
  const original = await ctx.db.get(row.journalEntryId);
  if (margin === null || !original || original.status !== "POSTED" || original.reversedByJournalEntryId || original.accountingDate !== command.accountingDate ||
      row.windowEnd !== command.accountingDate || row.currency.toUpperCase() !== command.currency.toUpperCase()) throw unverified();
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", row.journalEntryId!)).take(PRE_SYSTEM_READ_BOUND);
  const [retained, sales, cost, net] = await Promise.all([SYSTEM_KEYS.RETAINED_EARNINGS, SYSTEM_KEYS.PRE_SYSTEM_SALES, SYSTEM_KEYS.PRE_SYSTEM_COST_OF_SALES, SYSTEM_KEYS.PRE_SYSTEM_NET_RESULT]
    .map((key) => systemAccountIds(ctx, command.orgId, key)));
  const sum = (accounts: Set<Id<"chartOfAccounts">>, side: "debitMinor" | "creditMinor") => lines.filter((line) => accounts.has(line.accountId)).reduce((total, line) => total + line[side], 0);
  const onlyThese = lines.every((line) => retained.has(line.accountId) || sales.has(line.accountId) || cost.has(line.accountId) || net.has(line.accountId));
  const expectedLines = result?.mode === "NET_ONLY" ? 2 : 3;
  if (lines.length !== expectedLines || !onlyThese || sum(retained, "debitMinor") !== margin || sum(cost, "debitMinor") !== (row.costMinor ?? 0) || sum(sales, "creditMinor") !== (row.salesMinor ?? 0) ||
      sum(net, "creditMinor") !== (row.netResultMinor ?? 0) || sum(net, "debitMinor") !== 0 ||
      sum(retained, "creditMinor") !== 0 || sum(cost, "creditMinor") !== 0 || sum(sales, "debitMinor") !== 0) throw unverified();
}
