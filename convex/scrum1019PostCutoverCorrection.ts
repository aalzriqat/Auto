import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
// Read-only builder: it cannot write, so it may come from the raw module.
import { internalQuery } from "./_generated/server";
// The WRAPPED builder, never the raw one: its ctx.db fires the aggregate triggers (aggregateWiring.test.ts enforces it).
import { internalMutation } from "./functions";
import { getCumulativeBalancesAsOf } from "./accounting/accountSnapshots";
import { ensureCorrectionAccounts } from "./accounting/postCutoverCorrection";
import { postAccountingEvent } from "./accounting/postingEngine";
import { writeAuditLog } from "./utils/auditLog";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import {
  correctionEventKey, correctionVersion, POST_CUTOVER_EVENT, POST_CUTOVER_SOURCE, type CorrectionDirection,
} from "./utils/postCutoverCorrectionPayload";
import {
  inspectItem, itemPayload, itemSourceId, readBackProblems, refuse, requireOwnerActor, undoProblems, type ItemInspection,
} from "./utils/scrum1019Inspection";
import {
  SCRUM1019_APPROVAL, SCRUM1019_CURRENCY, SCRUM1019_ITEMS, SCRUM1019_ORG_ID, type Scrum1019Item,
} from "./utils/scrum1019Items";

/**
 * SCRUM-1019 (ONE-TIME, removable): the two doors of the Bloom Cars post-cutover correction. The operator runs
 * `planScrum1019` (reads only), then `applyScrum1019` with `mode: "rehearse"` (does every write and read-back, then rolls
 * back) and, once the owner has seen the rehearsal, `mode: "apply"`. Every journal goes through `postAccountingEvent`; the
 * figures come from the reviewed registry, never from the caller. Design record: docs/adr/2026-11-29-scrum1019-post-cutover-correction.md.
 */
type Ctx = QueryCtx | MutationCtx;

export interface ItemResult {
  itemId: string;
  direction: CorrectionDirection;
  alreadyApplied: boolean;
  eventId: string;
  journalEntryId: string;
  journalNumber: string;
}
export interface RunResult { mode: "rehearse" | "apply"; direction: CorrectionDirection; items: ItemResult[] }

const BALANCE_KEYS = [SYSTEM_KEYS.CASH_ON_HAND, SYSTEM_KEYS.BANK_ACCOUNT, SYSTEM_KEYS.OPENING_SUSPENSE] as const;

const items = (): ReadonlyArray<Scrum1019Item> => SCRUM1019_ITEMS;

/** Every internal contradiction of the registry itself (the plan reports it; the apply refuses on it). */
export function registrySelfCheck(registry: ReadonlyArray<Scrum1019Item>): { ok: boolean; problems: string[]; netCashMinor: number } {
  const problems: string[] = [];
  let netCashMinor = 0;
  const ids = new Set<string>();
  for (const item of registry) {
    if (ids.has(item.id)) problems.push(`${item.id}: duplicate item id`);
    ids.add(item.id);
    const original = item.original?.accountingEventId;
    if (original !== undefined && registry.some((other) => other !== item && other.original?.accountingEventId === original)) {
      problems.push(`${item.id}: shares an original event with another item`);
    }
    const debit = item.lines.filter((line) => line.side === "DEBIT").reduce((sum, line) => sum + line.amountMinor, 0);
    const credit = item.lines.filter((line) => line.side === "CREDIT").reduce((sum, line) => sum + line.amountMinor, 0);
    if (debit !== credit) problems.push(`${item.id}: debits ${debit} differ from credits ${credit}`);
    if (item.lines.some((line) => line.account === "CASH_ON_HAND") === false) problems.push(`${item.id}: no cash line`);
    for (const line of item.lines) {
      if (line.account === "CASH_ON_HAND") netCashMinor += line.side === "DEBIT" ? line.amountMinor : -line.amountMinor;
    }
    if (item.requires !== undefined && !registry.some((other) => other.id === item.requires)) problems.push(`${item.id}: requires an unknown item`);
  }
  return { ok: problems.length === 0, problems, netCashMinor };
}

async function loadOrg(ctx: Ctx): Promise<Doc<"organizations">> {
  const orgId = ctx.db.normalizeId("organizations", SCRUM1019_ORG_ID);
  const org = orgId === null ? null : await ctx.db.get(orgId);
  return org ?? refuse("SCRUM-1019: the pinned organization does not exist in this deployment.");
}

async function systemAccountIds(ctx: Ctx, orgId: Id<"organizations">): Promise<Map<string, Id<"chartOfAccounts">>> {
  const rows = await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(2000);
  const byKey = new Map<string, Id<"chartOfAccounts">>();
  for (const row of rows) if (row.systemKey !== undefined) byKey.set(row.systemKey, row._id);
  return byKey;
}

async function balances(ctx: Ctx, orgId: Id<"organizations">, asOf: number): Promise<Record<string, number>> {
  const ids = await systemAccountIds(ctx, orgId);
  const rows = await getCumulativeBalancesAsOf(ctx as QueryCtx, orgId, asOf);
  const out: Record<string, number> = {};
  for (const key of BALANCE_KEYS) {
    const accountId = ids.get(key);
    const row = accountId === undefined ? undefined : rows.find((candidate) => candidate.accountId === accountId);
    out[key] = row === undefined ? 0 : row.debitMinor - row.creditMinor;
  }
  return out;
}

const lineReport = (item: Scrum1019Item) => item.lines.map((line) => ({
  account: line.account, debitMinor: line.side === "DEBIT" ? line.amountMinor : 0,
  creditMinor: line.side === "CREDIT" ? line.amountMinor : 0, description: line.description,
}));

/** Read-only: every item's state and the journal it would post, the balances now and after, and the registry self-check. */
export async function planScrum1019Core(ctx: QueryCtx, args: { now: number }) {
  const org = await loadOrg(ctx);
  const inspections: ItemInspection[] = [];
  // Items that are READY or APPLIED so far in registry order: a dependant (B2 on B1) reads READY when its prerequisite is
  // READY earlier in this plan, and stays REFUSED when the prerequisite is REFUSED.
  const plannedEarlier = new Set<string>();
  for (const item of items()) {
    const inspection = await inspectItem(ctx, org._id, item, plannedEarlier);
    inspections.push(inspection);
    if (inspection.state === "READY" || inspection.state === "APPLIED") plannedEarlier.add(item.id);
  }
  const before = await balances(ctx, org._id, args.now);
  const after = { ...before };
  for (const inspection of inspections) {
    if (inspection.state !== "READY") continue;
    for (const line of inspection.item.lines) {
      const key = SYSTEM_KEYS[line.account];
      if (key in after) after[key] += line.side === "DEBIT" ? line.amountMinor : -line.amountMinor;
    }
  }
  const check = registrySelfCheck(items());
  const rows = inspections.map((inspection) => ({
    itemId: inspection.item.id, group: inspection.item.group, party: inspection.item.party, state: inspection.state,
    reasons: inspection.problems, accountingDateMs: inspection.item.accountingDateMs, lines: lineReport(inspection.item),
    originalJournalNumber: inspection.item.original?.journalNumber ?? inspection.item.forward?.journalNumber ?? null,
  }));
  const report = rows.map((row) => `${row.itemId} ${row.state}${row.reasons.length > 0 ? `: ${row.reasons.join("; ")}` : ""}`);
  return {
    organization: String(org._id), currency: SCRUM1019_CURRENCY, items: rows, registryCheck: check,
    balances: { now: before, afterReadyItems: after }, report,
  };
}

export const planScrum1019 = internalQuery({
  args: { actorId: v.id("users") },
  returns: v.any(),
  handler: async (ctx, { actorId }) => {
    const org = await loadOrg(ctx);
    await requireOwnerActor(ctx, org, actorId);
    return JSON.parse(JSON.stringify(await planScrum1019Core(ctx, { now: Date.now() }))) as unknown;
  },
});

/**
 * Runs the items in the order given, inside one transaction. `rehearse` performs every write and read-back, then throws a
 * ConvexError carrying the result so everything rolls back. A refusal anywhere discards every write of the call.
 */
export async function runScrum1019(
  ctx: MutationCtx,
  args: { actorId: Id<"users">; mode: "rehearse" | "apply"; direction: CorrectionDirection; itemIds: ReadonlyArray<string>; now: number },
): Promise<RunResult> {
  if (args.itemIds.length === 0) return refuse("SCRUM-1019: name at least one item.");
  if (new Set(args.itemIds).size !== args.itemIds.length) return refuse("SCRUM-1019: an item id is named twice.");
  const registry = items();
  const selected: Scrum1019Item[] = [];
  for (const id of args.itemIds) {
    const item = registry.find((candidate) => candidate.id === id);
    if (item === undefined) return refuse(`SCRUM-1019: unknown item id ${id}.`);
    selected.push(item);
  }
  const check = registrySelfCheck(registry);
  if (!check.ok) return refuse("SCRUM-1019: the item registry contradicts itself.", check.problems);
  const org = await loadOrg(ctx);
  const actor = await requireOwnerActor(ctx, org, args.actorId);
  if (args.direction === "apply") await ensureCorrectionAccounts(ctx, org._id, actor._id);

  const results: ItemResult[] = [];
  const events = new Map<string, Id<"accountingEvents">>();
  for (const item of selected) {
    const inspection = await inspectItem(ctx, org._id, item);
    const applied = inspection.state === "APPLIED";
    if (args.direction === "apply") {
      if (inspection.state === "UNDONE") return refuse(`SCRUM-1019: ${item.id} was applied and undone; it is not applied again.`);
      if (inspection.state === "REFUSED") return refuse(`SCRUM-1019: ${item.id} cannot be applied.`, inspection.problems);
      if (applied) {
        if (inspection.problems.length > 0) return refuse(`SCRUM-1019: ${item.id} is applied but the ledger differs from the registry.`, inspection.problems);
        const event = inspection.applyEvent!;
        const journal = (await ctx.db.get(event.journalEntryId!))!;
        results.push({ itemId: item.id, direction: "apply", alreadyApplied: true, eventId: event._id, journalEntryId: journal._id, journalNumber: journal.journalNumber });
        continue;
      }
    } else {
      if (inspection.state !== "APPLIED") return refuse(`SCRUM-1019: ${item.id} is ${inspection.state}; only an applied item is undone.`, inspection.problems);
      const blockers = await undoProblems(ctx, org._id, item);
      if (blockers.length > 0) return refuse(`SCRUM-1019: ${item.id} cannot be undone.`, blockers);
    }
    const date = args.direction === "apply" ? item.accountingDateMs : args.now;
    const posted = await postAccountingEvent(ctx, {
      orgId: org._id, eventType: POST_CUTOVER_EVENT, sourceType: POST_CUTOVER_SOURCE, sourceId: itemSourceId(item),
      eventVersion: correctionVersion(args.direction), accountingDate: date, occurredAt: args.now, currency: SCRUM1019_CURRENCY,
      idempotencyKey: correctionEventKey(item.id, args.direction), payload: { ...itemPayload(item, args.direction) },
      actorId: actor._id,
    });
    if (posted.eventId === null || posted.journalEntryId === null || posted.alreadyPosted) {
      return refuse(`SCRUM-1019: ${item.id} was not posted as a new journal.`);
    }
    events.set(item.id, posted.eventId);
    const journal = (await ctx.db.get(posted.journalEntryId))!;
    results.push({ itemId: item.id, direction: args.direction, alreadyApplied: false, eventId: posted.eventId, journalEntryId: journal._id, journalNumber: journal.journalNumber });
    await writeAuditLog(ctx, actor, {
      action: `SCRUM-1019_POST_CUTOVER_CORRECTION_${args.direction.toUpperCase()}`, targetTable: "accountingEvents", targetId: posted.eventId,
      orgId: org._id,
      before: { itemId: item.id, originalJournalNumber: item.original?.journalNumber ?? item.forward?.journalNumber ?? null },
      after: { journalNumber: journal.journalNumber, approval: SCRUM1019_APPROVAL },
    });
  }

  // Read the ledger back. Any difference from the registry throws and the whole call rolls back.
  for (const item of selected) {
    const eventId = events.get(item.id);
    if (eventId === undefined) continue;
    const event = (await ctx.db.get(eventId))!;
    const problems = await readBackProblems(ctx, org._id, item, args.direction, event);
    if (problems.length > 0) return refuse(`SCRUM-1019: read-back failed for ${item.id}; the books differ from the registry. Rolled back.`, problems);
  }
  const result: RunResult = { mode: args.mode, direction: args.direction, items: results };
  if (args.mode === "rehearse") throw new ConvexError({ code: "SCRUM1019_REHEARSAL_ROLLED_BACK", result: JSON.parse(JSON.stringify(result)) });
  return result;
}

export const applyScrum1019 = internalMutation({
  args: {
    actorId: v.id("users"),
    confirm: v.literal("SCRUM-1019"),
    mode: v.union(v.literal("rehearse"), v.literal("apply")),
    direction: v.union(v.literal("apply"), v.literal("undo")),
    itemIds: v.array(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, { actorId, mode, direction, itemIds }) =>
    await runScrum1019(ctx, { actorId, mode, direction, itemIds, now: Date.now() }),
});
