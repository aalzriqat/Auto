import { ConvexError, v } from "convex/values";
import { internalMutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { isManualJournal } from "./accounting/manualJournalAmounts";
import { MANUAL_JOURNAL_MAX_LINES } from "./utils/manualJournalPayload";
import { addBalanceMinor } from "./utils/money";

/**
 * SCRUM-1057 part 3a, R5: marks the manual journals that existed before the mark did. Operator-run (`convex run`), one
 * organization at a time, page by page until `isDone`; it is not part of the release rollout. Only an organization that has
 * legacy manual journals needs it (the manual-journal doors have been closed, so most have none).
 *
 * What it does for a journal that `isManualJournal` PROVES manual (a legacy journal with category MANUAL and no event, or an
 * event-backed one written before the engine marked it): it sets `manualJournal: true` on each unmarked line and adds the
 * line's amounts to `manualDebitMinor` / `manualCreditMinor` of the balance-snapshot row of that (organization, account,
 * currency, period) in the same transaction, so a reader's manual amount stays computed over exactly the rows it sums.
 *
 * Deliberate departures from a live manual post (part 3a design, R5):
 * - `manualOnly` is never set: a legacy row may hold system amounts this walk cannot tell apart, and R3 needs it to mean "only
 *   manual journals ever touched this row".
 * - A journal dated -1 (the opening placeholder date) is skipped, and so is a journal with more lines than a manual journal may
 *   have, or ANY of whose (account, currency, period) groups has no snapshot row (every group is checked before anything is written).
 *   Such a journal stays wholly unmarked, so a reader does not net any leg of it (it fails closed) and the page reports it in `journalsSkipped`.
 *
 * Idempotent: only unmarked lines are touched, and a line's mark and its snapshot amount change in one transaction, so a second
 * run finds nothing. Bounded: at most `numItems` journals per call.
 */

const DEFAULT_PAGE = 20;
// One page runs in ONE transaction. Per journal: the proof (<= 2 point reads), one line range, and at most 100 groups (one snapshot
// range each) plus their writes, so about 104 range reads for a 100-line journal. 20 journals x 104 = 2,080, under Convex's 4,096
// reads-per-transaction limit; the former cap of 50 (about 5,200) was not.
const MAX_PAGE = 20;
const OPENING_PLACEHOLDER_DATE = -1;

type Outcome = { marked: number; skipped: boolean };
type JournalGroup = { accountId: Id<"chartOfAccounts">; currency: string; debitMinor: number; creditMinor: number; lines: Doc<"journalLines">[] };

async function markJournal(ctx: MutationCtx, entry: Doc<"journalEntries">): Promise<Outcome> {
  if (entry.accountingDate === OPENING_PLACEHOLDER_DATE || !entry.periodId) return { marked: 0, skipped: true };
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).take(MANUAL_JOURNAL_MAX_LINES + 1);
  if (lines.length > MANUAL_JOURNAL_MAX_LINES) return { marked: 0, skipped: true };
  const periodId: Id<"accountingPeriods"> = entry.periodId;
  const byKey = new Map<string, JournalGroup>();
  for (const line of lines) {
    if (line.manualJournal === true || line.orgId !== entry.orgId) continue;
    const key = `${line.accountId}__${line.currency}`;
    const group = byKey.get(key) ?? { accountId: line.accountId, currency: line.currency, debitMinor: 0, creditMinor: 0, lines: [] };
    group.debitMinor = addBalanceMinor(group.debitMinor, line.debitMinor);
    group.creditMinor = addBalanceMinor(group.creditMinor, line.creditMinor);
    group.lines.push(line);
    byKey.set(key, group);
  }
  // Preflight: every group needs its snapshot row BEFORE anything is written. A journal is marked in full or not at all: a
  // partial mark would net only some legs of the journal and could excuse an unrelated difference (ADR R5).
  const targets: Array<{ row: Doc<"accountBalanceSnapshots">; group: JournalGroup }> = [];
  for (const group of byKey.values()) {
    const row = await ctx.db.query("accountBalanceSnapshots")
      .withIndex("by_org_account_currency_period_shard", (q) => q.eq("orgId", entry.orgId).eq("accountId", group.accountId).eq("currency", group.currency).eq("periodId", periodId))
      .first();
    if (!row) return { marked: 0, skipped: true };
    targets.push({ row, group });
  }
  let marked = 0;
  for (const { row, group } of targets) {
    await ctx.db.patch(row._id, {
      manualDebitMinor: addBalanceMinor(row.manualDebitMinor ?? 0, group.debitMinor),
      manualCreditMinor: addBalanceMinor(row.manualCreditMinor ?? 0, group.creditMinor),
    });
    for (const line of group.lines) await ctx.db.patch(line._id, { manualJournal: true });
    marked += group.lines.length;
  }
  return { marked, skipped: false };
}

export const runPage = internalMutation({
  args: {
    orgId: v.id("organizations"),
    numItems: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    journalsMarked: v.number(),
    linesMarked: v.number(),
    journalsSkipped: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.min(Math.max(Math.floor(args.numItems ?? DEFAULT_PAGE), 1), MAX_PAGE);
    if (!(await ctx.db.get(args.orgId))) throw new ConvexError("The organization does not exist.");
    const page = await ctx.db.query("journalEntries").withIndex("by_org", (q) => q.eq("orgId", args.orgId)).paginate({ numItems, cursor: args.cursor ?? null });
    let journalsMarked = 0;
    let linesMarked = 0;
    let journalsSkipped = 0;
    for (const entry of page.page) {
      // The proof reads the journal's own event; a ReadHeadroomExhausted here aborts the page (nothing is half-marked).
      if (!(await isManualJournal(ctx, args.orgId, entry))) continue;
      const outcome = await markJournal(ctx, entry);
      linesMarked += outcome.marked;
      if (outcome.marked > 0) journalsMarked += 1;
      if (outcome.skipped) journalsSkipped += 1;
    }
    return { journalsMarked, linesMarked, journalsSkipped, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});
