import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
// Read-only builder: it cannot write, so it may come from the raw module.
import { internalQuery } from "./_generated/server";
// The WRAPPED builder, never the raw one: its ctx.db fires the aggregate triggers (aggregateWiring.test.ts enforces it).
import { internalMutation } from "./functions";
import { getCumulativeBalancesAsOf } from "./accounting/accountSnapshots";
import { resolveSystemAccount } from "./accounting/chartAccountsRead";
import { postAccountingEvent } from "./accounting/postingEngine";
import { writeAuditLog } from "./utils/auditLog";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { toMinorUnits } from "./utils/money";
import { claimCorrectionInForce } from "./utils/openingSupplierClaimCorrectionProof";
import {
  claimCorrectionLegs, openingClaimCorrectionKey, openingClaimCorrectionVersion, OPENING_CLAIM_CORRECTION_EVENT, OPENING_CLAIM_CORRECTION_SOURCE,
  type ClaimCorrectionDirection, type OpeningClaimCorrectionPayload,
} from "./utils/openingSupplierClaimCorrectionPayload";
import { checkPostingAllowed } from "./utils/postingPeriod";
import {
  inspectOpeningClaim, openingClaimItems, openingClaimRegistryProblems, type ClaimInspection,
} from "./utils/scrum1019OpeningClaimInspection";
import { SCRUM1019_OPENING_CLAIM_CONFIRM, type OpeningClaimItem } from "./utils/scrum1019OpeningClaimItems";
import { SCRUM1019_APPROVAL, SCRUM1019_CURRENCY, SCRUM1019_ORG_ID } from "./utils/scrum1019Items";
import { refuse, requireOwnerActor } from "./utils/scrum1019Inspection";

/**
 * SCRUM-1019 (ONE-TIME, removable): the two doors of the Bloom Cars opening supplier-claim correction (item OC1). The operator
 * runs `planScrum1019OpeningClaim` (reads only), then `applyScrum1019OpeningClaim` with `mode: "rehearse"` (does every write
 * and read-back, then rolls back) and, once the owner has seen the rehearsal, `mode: "apply"`. Every journal goes through
 * `postAccountingEvent`; the figures come from the reviewed registry, never from the caller. The door changes the claim row
 * FIRST and posts second: the engine hook requires the row to already hold the corrected amount, so no other caller can post
 * this event without the row change. Design record: docs/adr/2026-11-30-opening-supplier-claim-correction.md.
 */
type Ctx = QueryCtx | MutationCtx;

/** The receipt command's status rule, kept local: one door module does not import another. */
function recoveryStatusOf(args: { amountDueMinor: number; amountRecoveredMinor: number; reversed: boolean }): Doc<"supplierCostRecoveries">["status"] {
  if (args.reversed) return "REVERSED";
  if (args.amountRecoveredMinor <= 0) return "OPEN";
  return args.amountRecoveredMinor >= args.amountDueMinor ? "RECOVERED" : "PARTIALLY_RECOVERED";
}
type ControlKey = typeof SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS | typeof SYSTEM_KEYS.RETAINED_EARNINGS | typeof SYSTEM_KEYS.OPENING_SUSPENSE;
const BALANCE_KEYS: readonly ControlKey[] = [SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS, SYSTEM_KEYS.RETAINED_EARNINGS, SYSTEM_KEYS.OPENING_SUSPENSE];
const ROW_READ_BOUND = 2000;

export interface ClaimDoorResult {
  mode: "rehearse" | "apply";
  direction: ClaimCorrectionDirection;
  itemId: string;
  alreadyApplied: boolean;
  eventId: string;
  journalEntryId: string;
  journalNumber: string;
  row: { amountDueMinor: number; amountRecoveredMinor: number; status: string };
  controlAccount: { balanceMinor: number; rowsMinor: number };
}

async function loadOrg(ctx: Ctx): Promise<Doc<"organizations">> {
  const orgId = ctx.db.normalizeId("organizations", SCRUM1019_ORG_ID);
  const org = orgId === null ? null : await ctx.db.get(orgId);
  return org ?? refuse("SCRUM-1019: the pinned organization does not exist in this deployment.");
}

/** The signed balance (debit minus credit) of the three accounts the correction touches, by system key, as of a date. */
async function balances(ctx: Ctx, orgId: Id<"organizations">, asOf: number): Promise<Record<ControlKey, number>> {
  const rows = await getCumulativeBalancesAsOf(ctx as QueryCtx, orgId, asOf);
  const out = { RECEIVABLE_FROM_SUPPLIERS: 0, RETAINED_EARNINGS: 0, OPENING_SUSPENSE: 0 } as Record<ControlKey, number>;
  for (const key of BALANCE_KEYS) {
    const accountId = await resolveSystemAccount(ctx, orgId, key);
    const row = rows.find((candidate) => candidate.accountId === accountId);
    out[key] = row === undefined ? 0 : row.debitMinor - row.creditMinor;
  }
  return out;
}

const LEG_ACCOUNT: Record<"RETAINED" | "SUSPENSE" | "CONTROL", ControlKey> = {
  RETAINED: SYSTEM_KEYS.RETAINED_EARNINGS, SUSPENSE: SYSTEM_KEYS.OPENING_SUSPENSE, CONTROL: SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS,
};

/** The journal lines the item posts in a direction, by system key: the same legs the rule and the proof use. */
function lineReport(item: OpeningClaimItem, direction: ClaimCorrectionDirection) {
  return claimCorrectionLegs(item, direction).map((leg) => ({ account: LEG_ACCOUNT[leg.kind], debitMinor: leg.debitMinor, creditMinor: leg.creditMinor }));
}
/** Read-only: the item's state and the journal it would post, the balances now and after, and the registry self-check. */
export async function planScrum1019OpeningClaimCore(ctx: QueryCtx, args: { now: number }) {
  const org = await loadOrg(ctx);
  const registry = openingClaimItems();
  const inspections: ClaimInspection[] = [];
  for (const item of registry) inspections.push(await inspectOpeningClaim(ctx, org._id, item));
  const now = await balances(ctx, org._id, args.now);
  const after = { ...now };
  for (const inspection of inspections) {
    if (inspection.state !== "READY") continue;
    for (const line of lineReport(inspection.item, "apply")) after[line.account] += line.debitMinor - line.creditMinor;
  }
  const rows = inspections.map((inspection) => ({
    itemId: inspection.item.id, state: inspection.state, reasons: inspection.problems, lines: lineReport(inspection.item, "apply"),
    row: inspection.row === null ? null : {
      amountDueMinor: inspection.row.amountDueMinor, amountRecoveredMinor: inspection.row.amountRecoveredMinor, status: inspection.row.status,
    },
  }));
  return {
    organization: String(org._id), currency: SCRUM1019_CURRENCY, items: rows, registryProblems: openingClaimRegistryProblems(registry),
    balances: { now, afterReadyItems: after },
    report: rows.map((row) => `${row.itemId} ${row.state}${row.reasons.length > 0 ? `: ${row.reasons.join("; ")}` : ""}`),
  };
}

export const planScrum1019OpeningClaim = internalQuery({
  args: { actorId: v.id("users") },
  returns: v.any(),
  handler: async (ctx, { actorId }) => {
    const org = await loadOrg(ctx);
    await requireOwnerActor(ctx, org, actorId);
    return JSON.parse(JSON.stringify(await planScrum1019OpeningClaimCore(ctx, { now: Date.now() }))) as unknown;
  },
});

/**
 * The sum, in minor units, of every supplier row that posts to the control account, computed WITHOUT the claim proof:
 * non-REVERSED recoveries (an opening row posts to its declared allocation account, a native row to Receivable from
 * Suppliers) and non-CANCELLED margin receivables. Null when a read is full (never a partial sum).
 */
async function independentRowsMinor(ctx: Ctx, orgId: Id<"organizations">, controlId: Id<"chartOfAccounts">): Promise<number | null> {
  const recoveries = await ctx.db.query("supplierCostRecoveries").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(ROW_READ_BOUND + 1);
  const receivables = await ctx.db.query("vehicleSupplierReceivables").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(ROW_READ_BOUND + 1);
  if (recoveries.length > ROW_READ_BOUND || receivables.length > ROW_READ_BOUND) return null;
  const receivableAccount = await resolveSystemAccount(ctx, orgId, SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS);
  let sum = 0;
  // An opening draft is large and shared by many rows: read each once so the read stays well inside the per-function limits.
  const drafts = new Map<string, Doc<"openingBalanceDrafts"> | null>();
  for (const row of recoveries) {
    if (row.status === "REVERSED") continue;
    let accountId: Id<"chartOfAccounts"> | undefined = receivableAccount;
    if (row.origin === "OPENING") {
      if (!drafts.has(row.openingBalanceDraftId)) drafts.set(row.openingBalanceDraftId, await ctx.db.get(row.openingBalanceDraftId));
      accountId = drafts.get(row.openingBalanceDraftId)?.allocations?.find((allocation) => allocation.rowKey === row.openingRowKey)?.accountId;
    }
    if (accountId === controlId) sum += row.amountDueMinor - row.amountRecoveredMinor;
  }
  if (controlId === receivableAccount) {
    for (const row of receivables) {
      if (row.status === "CANCELLED") continue;
      sum += toMinorUnits(row.amountDue, row.currency) - toMinorUnits(row.amountReceived ?? 0, row.currency);
    }
  }
  return sum;
}

/** Every difference between what the item says and what the books now hold; empty when they agree. */
async function readBackProblems(
  ctx: MutationCtx, orgId: Id<"organizations">, item: OpeningClaimItem, direction: ClaimCorrectionDirection,
  eventId: Id<"accountingEvents">, now: number,
): Promise<string[]> {
  const problems: string[] = [];
  const apply = direction === "apply";
  const event = await ctx.db.get(eventId);
  const rowId = ctx.db.normalizeId("supplierCostRecoveries", item.recoveryId);
  const row = rowId === null ? null : await ctx.db.get(rowId);
  if (!event || event.status !== "POSTED" || event.journalEntryId === undefined) return ["the event is not POSTED with a journal"];
  if (!row) return ["the claim row is missing"];
  const expectedDue = apply ? item.allocationMinor - item.reductionMinor : item.allocationMinor;
  if (row.amountDueMinor !== expectedDue) problems.push(`the row holds ${row.amountDueMinor}, expected ${expectedDue}`);
  const expectedStatus = recoveryStatusOf({ amountDueMinor: expectedDue, amountRecoveredMinor: row.amountRecoveredMinor, reversed: false });
  if (row.status !== expectedStatus) problems.push(`the row status is ${row.status}, expected ${expectedStatus}`);
  const journal = await ctx.db.get(event.journalEntryId);
  if (!journal || journal.status !== "POSTED" || journal.category !== "ADJUSTMENT") problems.push("the journal is not a POSTED adjustment");
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", event.journalEntryId!)).take(11);
  const wanted = lineReport(item, direction);
  const keyOf = async (accountId: Id<"chartOfAccounts">) => (await ctx.db.get(accountId))?.systemKey ?? "";
  const seen: Array<{ account: string; debitMinor: number; creditMinor: number }> = [];
  for (const line of lines) seen.push({ account: await keyOf(line.accountId), debitMinor: line.debitMinor, creditMinor: line.creditMinor });
  const same = (a: { account: string; debitMinor: number; creditMinor: number }, b: typeof a) =>
    a.account === b.account && a.debitMinor === b.debitMinor && a.creditMinor === b.creditMinor;
  if (seen.length !== wanted.length || !wanted.every((want) => seen.some((have) => same(have, want)))) problems.push("the journal lines differ from the registry");
  const refreshed = row;
  const state = await claimCorrectionInForce(ctx, orgId, refreshed);
  if (state === null || state.reductionMinor !== (apply ? item.reductionMinor : 0)) problems.push("the stored events do not prove the expected reduction");
  const controlId = await resolveSystemAccount(ctx, orgId, SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS);
  const rowsMinor = await independentRowsMinor(ctx, orgId, controlId);
  const control = (await balances(ctx, orgId, Math.max(now, journal?.accountingDate ?? now)))[SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS];
  if (rowsMinor === null) problems.push("the supplier rows cannot be summed in full");
  else if (control !== rowsMinor) problems.push(`Receivable from Suppliers holds ${control}, its rows sum to ${rowsMinor}`);
  return problems;
}

/**
 * Applies or undoes the item inside one transaction. `rehearse` performs every write and read-back, then throws a ConvexError
 * carrying the result so everything rolls back. A refusal anywhere discards every write of the call.
 */
export async function runScrum1019OpeningClaim(
  ctx: MutationCtx, args: { actorId: Id<"users">; mode: "rehearse" | "apply"; direction: ClaimCorrectionDirection; now: number },
): Promise<ClaimDoorResult> {
  const registry = openingClaimItems();
  const registryProblems = openingClaimRegistryProblems(registry);
  if (registryProblems.length > 0) return refuse("SCRUM-1019: the opening claim registry contradicts itself.", registryProblems);
  const item = registry.find((candidate) => candidate.id === "OC1");
  if (item === undefined) return refuse("SCRUM-1019: item OC1 is not registered.");
  const org = await loadOrg(ctx);
  const actor = await requireOwnerActor(ctx, org, args.actorId);
  const inspection = await inspectOpeningClaim(ctx, org._id, item);
  const row = inspection.row;
  const basis = inspection.basis;
  const finish = async (result: ClaimDoorResult): Promise<ClaimDoorResult> => {
    if (args.mode === "rehearse") throw new ConvexError({ code: "SCRUM1019_OC1_REHEARSAL_ROLLED_BACK", result: JSON.parse(JSON.stringify(result)) });
    return result;
  };
  const describe = async (eventId: Id<"accountingEvents">, alreadyApplied: boolean): Promise<ClaimDoorResult> => {
    const event = (await ctx.db.get(eventId))!;
    const journal = (await ctx.db.get(event.journalEntryId!))!;
    const stored = (await ctx.db.get(row!._id))!;
    const controlId = await resolveSystemAccount(ctx, org._id, SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS);
    return {
      mode: args.mode, direction: args.direction, itemId: item.id, alreadyApplied, eventId: String(event._id), journalEntryId: String(journal._id),
      journalNumber: journal.journalNumber,
      row: { amountDueMinor: stored.amountDueMinor, amountRecoveredMinor: stored.amountRecoveredMinor, status: stored.status },
      controlAccount: {
        balanceMinor: (await balances(ctx, org._id, Math.max(args.now, journal.accountingDate)))[SYSTEM_KEYS.RECEIVABLE_FROM_SUPPLIERS],
        rowsMinor: (await independentRowsMinor(ctx, org._id, controlId)) ?? -1,
      },
    };
  };

  if (args.direction === "apply") {
    if (inspection.state === "UNDONE") return refuse(`SCRUM-1019: ${item.id} was applied and undone; it is not applied again.`);
    if (inspection.state === "REFUSED") return refuse(`SCRUM-1019: ${item.id} cannot be applied.`, inspection.problems);
    if (inspection.state === "APPLIED") {
      if (inspection.problems.length > 0) return refuse(`SCRUM-1019: ${item.id} is applied but the books differ from the registry.`, inspection.problems);
      // Applied: the existing journal, with no engine call and no row write.
      return await finish(await describe(inspection.applyEvent!._id, true));
    }
  } else {
    if (inspection.state !== "APPLIED" || inspection.problems.length > 0) {
      return refuse(`SCRUM-1019: ${item.id} is ${inspection.state}; only an applied item is undone.`, inspection.problems);
    }
    if (!(await checkPostingAllowed(ctx, org._id, basis!.asOfDate)).ok) {
      return refuse(`SCRUM-1019: ${item.id} cannot be undone: the accounting period of the opening date is not open.`);
    }
  }

  // Patch first, post second: the engine hook requires the row to already hold the new amount.
  const apply = args.direction === "apply";
  const nextDue = apply ? item.allocationMinor - item.reductionMinor : item.allocationMinor;
  const before = { amountDueMinor: row!.amountDueMinor, status: row!.status };
  await ctx.db.patch(row!._id, {
    amountDueMinor: nextDue,
    status: recoveryStatusOf({ amountDueMinor: nextDue, amountRecoveredMinor: row!.amountRecoveredMinor, reversed: false }),
    updatedAt: args.now,
  });
  const payload: OpeningClaimCorrectionPayload = {
    itemId: item.id, direction: args.direction, recoveryId: item.recoveryId, openingDraftId: item.openingDraftId,
    openingRowKey: item.openingRowKey, reductionMinor: item.reductionMinor, retainedEarningsMinor: item.retainedEarningsMinor,
    suspenseMinor: item.suspenseMinor, suspenseSide: item.suspenseSide,
  };
  const posted = await postAccountingEvent(ctx, {
    orgId: org._id, eventType: OPENING_CLAIM_CORRECTION_EVENT, sourceType: OPENING_CLAIM_CORRECTION_SOURCE, sourceId: item.recoveryId,
    eventVersion: openingClaimCorrectionVersion(args.direction), accountingDate: basis!.asOfDate, occurredAt: args.now,
    currency: SCRUM1019_CURRENCY, idempotencyKey: openingClaimCorrectionKey(item.recoveryId, args.direction), payload: { ...payload },
    actorId: actor._id,
  });
  if (posted.eventId === null || posted.journalEntryId === null || posted.alreadyPosted) {
    return refuse(`SCRUM-1019: ${item.id} was not posted as a new journal.`);
  }
  const result = await describe(posted.eventId, false);
  await writeAuditLog(ctx, actor, {
    action: `SCRUM-1019_OPENING_CLAIM_CORRECTION_${args.direction.toUpperCase()}`, targetTable: "accountingEvents", targetId: posted.eventId,
    orgId: org._id, before: { itemId: item.id, recoveryId: item.recoveryId, ...before },
    after: { journalNumber: result.journalNumber, approval: SCRUM1019_APPROVAL, amountDueMinor: nextDue },
  });
  // Read the books back. Any difference throws and the whole call rolls back.
  const problems = await readBackProblems(ctx, org._id, item, args.direction, posted.eventId, args.now);
  if (problems.length > 0) return refuse(`SCRUM-1019: read-back failed for ${item.id}; the books differ from the registry. Rolled back.`, problems);
  return await finish(result);
}

export const applyScrum1019OpeningClaim = internalMutation({
  args: {
    actorId: v.id("users"),
    confirm: v.literal(SCRUM1019_OPENING_CLAIM_CONFIRM),
    mode: v.union(v.literal("rehearse"), v.literal("apply")),
    direction: v.union(v.literal("apply"), v.literal("undo")),
  },
  returns: v.any(),
  handler: async (ctx, { actorId, mode, direction }) => await runScrum1019OpeningClaim(ctx, { actorId, mode, direction, now: Date.now() }),
});
