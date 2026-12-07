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
 * A reversed manual journal and its proven mirror are ONE unit (ADR R5): the original, its `reversedByJournalEntryId` mirror and
 * the mirror's own proof are all required, the groups of BOTH are checked before anything is written, and both are marked or
 * neither is. The walk decides the unit at whichever member it reaches first (a mirror is decided through its original) and
 * the other member is then a no-op, so a pair split across two pages is handled once. A journal with a line of another
 * organization is skipped whole.
 *
 * Idempotent: only unmarked lines are touched, and a line's mark and its snapshot amount change in one transaction, so a second
 * run finds nothing. Bounded by a READ BUDGET, not a journal count (see `PAGE_BUDGET`): the cursor is the position (creation time and
 * id) of the last entry handled, and a page always handles at least one unit.
 */

const DEFAULT_PAGE = 50;
const MAX_PAGE = 100;
const OPENING_PLACEHOLDER_DATE = -1;

/**
 * The read budget of one page, in database operations (the `databaseQueries` metric of `ctx.meta.getTransactionMetrics()`: point
 * reads and index ranges, wrapper and trigger reads included), against Convex's 4,096 per transaction
 * (https://docs.convex.dev/production/state/limits). The cost of a unit is derived from what it holds, with coefficients measured
 * under convex-test `transactionLimits` (the cost test in manualJournalMarkBackfill.scrum1057.test.ts re-measures them). One journal
 * measured 25 operations at 2 lines and 2 groups, 1,005 at 100 lines and 2 groups, and 1,103 at 100 lines and 100 groups, that is
 * 3 + 10 per line + 1 per group: each line costs a point read, a patch and the reads of the line triggers (a fixed 100-line,
 * 100-group journal is ~1.1k, a pair ~2.2k). The model rounds that up:
 * a unit costs `UNIT_BASE + UNIT_PER_LINE * unmarked lines + UNIT_PER_GROUP * groups`, and every examined journal costs
 * `EXAMINE_COST`. 2,800 leaves more than a quarter of the limit unused as slack for the model's error, and the live metric
 * is asked as well when the context reports one. A unit that cannot fit even alone is skipped and reported, never retried forever.
 */
export const PAGE_BUDGET = 2_800;
export const EXAMINE_COST = 4;
export const UNIT_BASE = 12;
export const UNIT_PER_LINE = 10;
export const UNIT_PER_GROUP = 2;
const LIVE_RESERVE = 400;

export function unitCost(lines: number, groups: number): number {
  return UNIT_BASE + UNIT_PER_LINE * lines + UNIT_PER_GROUP * groups;
}

type Outcome = { marked: number; skipped: boolean };
type JournalGroup = { accountId: Id<"chartOfAccounts">; currency: string; periodId: Id<"accountingPeriods">; debitMinor: number; creditMinor: number; lines: Doc<"journalLines">[] };
type Entry = Doc<"journalEntries">;
type Resolved = "NONE" | "ELSEWHERE" | "SKIP" | Entry[];

const positionOf = (e: Entry) => `${e._creationTime}|${e._id}`;
/** True when `a` is walked before `b` (creation time, then id: the order of the `by_org` index). */
const walkedBefore = (a: Entry, b: Entry) => a._creationTime < b._creationTime || (a._creationTime === b._creationTime && a._id < b._id);

/** Which journals form the unit `entry` belongs to, decided here or already decided when the walk reached the other member. */
async function resolveUnit(ctx: MutationCtx, entry: Entry): Promise<Resolved> {
  const kind = await isManualJournal(ctx, entry.orgId, entry);
  if (!kind) return "NONE";
  if (kind === "MIRROR") {
    const original = entry.reversalOfJournalEntryId ? await ctx.db.get(entry.reversalOfJournalEntryId) : null;
    if (!original || original.orgId !== entry.orgId || original.reversedByJournalEntryId !== entry._id) return "SKIP";
    if (!(await isManualJournal(ctx, entry.orgId, original))) return "SKIP";
    return walkedBefore(original, entry) ? "ELSEWHERE" : [original, entry];
  }
  const mirrorId = entry.reversedByJournalEntryId;
  if (!mirrorId) return entry.status === "REVERSED" ? "SKIP" : [entry];
  const mirror = await ctx.db.get(mirrorId);
  if (!mirror || mirror.orgId !== entry.orgId || mirror.reversalOfJournalEntryId !== entry._id) return "SKIP";
  if ((await isManualJournal(ctx, entry.orgId, mirror)) !== "MIRROR") return "SKIP";
  return walkedBefore(mirror, entry) ? "ELSEWHERE" : [entry, mirror];
}

type Plan = "SKIP" | "DONE" | { groups: JournalGroup[]; lineCount: number };

/** The unmarked lines of every member grouped by (account, currency, period). SKIP when any member cannot be marked at all. */
async function planUnit(ctx: MutationCtx, members: Entry[]): Promise<Plan> {
  const byKey = new Map<string, JournalGroup>();
  let lineCount = 0;
  for (const entry of members) {
    if (entry.accountingDate === OPENING_PLACEHOLDER_DATE || !entry.periodId) return "SKIP";
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entry._id)).take(MANUAL_JOURNAL_MAX_LINES + 1);
    if (lines.length > MANUAL_JOURNAL_MAX_LINES || lines.some((line) => line.orgId !== entry.orgId)) return "SKIP";
    for (const line of lines) {
      if (line.manualJournal === true) continue;
      const key = `${line.accountId}__${line.currency}__${entry.periodId}`;
      const group = byKey.get(key) ?? { accountId: line.accountId, currency: line.currency, periodId: entry.periodId, debitMinor: 0, creditMinor: 0, lines: [] };
      group.debitMinor = addBalanceMinor(group.debitMinor, line.debitMinor);
      group.creditMinor = addBalanceMinor(group.creditMinor, line.creditMinor);
      group.lines.push(line);
      byKey.set(key, group);
      lineCount += 1;
    }
  }
  return lineCount === 0 ? "DONE" : { groups: [...byKey.values()], lineCount };
}

/** Marks the whole unit or none of it: every group's snapshot row is read BEFORE anything is written (ADR R5). */
async function markUnit(ctx: MutationCtx, orgId: Id<"organizations">, groups: JournalGroup[]): Promise<Outcome> {
  const targets: Array<{ row: Doc<"accountBalanceSnapshots">; group: JournalGroup }> = [];
  for (const group of groups) {
    const row = await ctx.db.query("accountBalanceSnapshots")
      .withIndex("by_org_account_currency_period_shard", (q) => q.eq("orgId", orgId).eq("accountId", group.accountId).eq("currency", group.currency).eq("periodId", group.periodId))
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

/** The `databaseQueries` metric, or undefined when the context reports none. */
async function queriesUsedAndRemaining(ctx: MutationCtx): Promise<{ used: number; remaining: number } | undefined> {
  const read = ctx.meta?.getTransactionMetrics;
  if (typeof read !== "function") return undefined;
  return (await read.call(ctx.meta)).databaseQueries;
}

function parseCursor(cursor: string | null | undefined): { time: number; id: string } | null {
  if (!cursor) return null;
  const at = cursor.indexOf("|");
  const time = Number(cursor.slice(0, at));
  return at < 1 || !Number.isFinite(time) ? null : { time, id: cursor.slice(at + 1) };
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
    /** The `databaseQueries` this page used (absent when the context reports no metrics): the measurement behind `PAGE_BUDGET`. */
    queriesUsed: v.optional(v.number()),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.min(Math.max(Math.floor(args.numItems ?? DEFAULT_PAGE), 1), MAX_PAGE);
    if (!(await ctx.db.get(args.orgId))) throw new ConvexError("The organization does not exist.");
    const from = parseCursor(args.cursor);
    const startMetric = await queriesUsedAndRemaining(ctx);
    const walk = ctx.db.query("journalEntries")
      .withIndex("by_org", (q) => (from ? q.eq("orgId", args.orgId).gte("_creationTime", from.time) : q.eq("orgId", args.orgId)))[Symbol.asyncIterator]();
    let journalsMarked = 0;
    let linesMarked = 0;
    let journalsSkipped = 0;
    let examined = 0;
    let spent = 0;
    let last = args.cursor ?? "";
    let isDone = true;
    let passedCursor = !from;
    for (let next = await walk.next(); !next.done; next = await walk.next()) {
      const entry: Entry = next.value;
      if (!passedCursor) {
        // Entries sharing the cursor's creation time come in index order: skip up to and including the cursor's own id.
        if (entry._creationTime === from?.time) { passedCursor = entry._id === from.id; continue; }
        passedCursor = true;
      }
      if (examined >= numItems) { isDone = false; break; }
      examined += 1;
      spent += EXAMINE_COST;
      const unit = await resolveUnit(ctx, entry);
      if (unit === "SKIP") journalsSkipped += 1;
      if (Array.isArray(unit)) {
        const plan = await planUnit(ctx, unit);
        if (plan === "SKIP") journalsSkipped += unit.length;
        else if (plan !== "DONE") {
          const cost = unitCost(plan.lineCount, plan.groups.length);
          const live = await queriesUsedAndRemaining(ctx);
          const fresh = last === (args.cursor ?? "");
          const aloneFits = cost + EXAMINE_COST <= PAGE_BUDGET && !(fresh && live !== undefined && live.remaining < cost + LIVE_RESERVE);
          if (!aloneFits) journalsSkipped += unit.length;
          else if (spent + cost > PAGE_BUDGET || (live !== undefined && live.remaining < cost + LIVE_RESERVE)) { isDone = false; break; }
          else {
            const outcome = await markUnit(ctx, entry.orgId, plan.groups);
            spent += cost;
            if (outcome.skipped) journalsSkipped += unit.length;
            else { linesMarked += outcome.marked; journalsMarked += unit.length; }
          }
        }
      }
      last = positionOf(entry);
    }
    const endMetric = await queriesUsedAndRemaining(ctx);
    return {
      journalsMarked, linesMarked, journalsSkipped, isDone, continueCursor: isDone ? "_end_cursor" : last,
      ...(startMetric && endMetric ? { queriesUsed: endMetric.used - startMetric.used } : {}),
    };
  },
});