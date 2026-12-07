import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getCumulativeBalancesAsOf } from "../accounting/accountSnapshots";
import { SYSTEM_KEYS } from "./defaultChart";
import { toMinorUnits } from "./money";
import { checkPostingAllowed } from "./postingPeriod";
import { itemEvents, readBackProblems } from "./scrum1019Inspection";
import { SCRUM1019_ITEMS } from "./scrum1019Items";
import { SCRUM1082_CURRENCY, SCRUM1082_ORG_ID, SCRUM1082_TARGETS } from "./scrum1082Targets";
import { computeVehicleCapitalizedCost } from "./vehicleCost";

/**
 * SCRUM-1082 (ONE-TIME, removable): everything the retirement of the duplicated E-Star opening row is pinned to, read from the
 * stored rows. The door's plan, its apply and the engine hook all call `estarProblems`, so no caller reaches the engine with a
 * state the door would refuse. Reads only. Phase "before": row A in stock and the ledger as exported; "after": row A ARCHIVED and
 * 1400 and 1900 moved by exactly the pinned amount.
 */
type Ctx = QueryCtx | MutationCtx;
export type EstarPhase = "before" | "after";

export interface EstarLedger { inventoryMinor: number; suspenseMinor: number; cashMinor: number }

/** Signed (debit minus credit) balances of 1400, 1900 and 1100 as of an instant, from the period snapshots. */
export async function estarLedger(ctx: Ctx, orgId: Id<"organizations">, asOf: number): Promise<EstarLedger> {
  const accounts = await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(500);
  const keyOf = new Map(accounts.filter((a) => a.systemKey !== undefined).map((a) => [String(a._id), a.systemKey as string] as const));
  const net: Record<string, number> = {};
  for (const b of await getCumulativeBalancesAsOf(ctx as QueryCtx, orgId, asOf)) {
    const key = keyOf.get(String(b.accountId));
    if (key !== undefined) net[key] = (net[key] ?? 0) + b.debitMinor - b.creditMinor;
  }
  return {
    inventoryMinor: net[SYSTEM_KEYS.VEHICLE_INVENTORY] ?? 0, suspenseMinor: net[SYSTEM_KEYS.OPENING_SUSPENSE] ?? 0,
    cashMinor: net[SYSTEM_KEYS.CASH_ON_HAND] ?? 0,
  };
}

/**
 * The bound of the in-apply tie-out: at most this many in-stock vehicles of one organisation. Production holds 25 vehicles in all (read
 * 2026-12-07), so 400 is 16 times its size and stays far under Convex's per-transaction read limits (each vehicle reads its own
 * expenses). Past it the evidence is TRUNCATED and the check refuses: it never reports a partial sum as a reconciliation.
 */
export const ESTAR_TIEOUT_MAX_VEHICLES = 400;
const IN_STOCK_STATUSES = ["AVAILABLE", "RESERVED", "IN_INSPECTION", "IN_REPAIR", "SOURCING"] as const;

/**
 * A bounded, strict form of the inventory-vs-ledger tie-out (the report `vehicleInventoryReconciliation` reads without a bound; the
 * plan still prints that report). Vehicle Inventory (1400) as of now, from the period snapshots, must equal the capitalised cost of every
 * vehicle still in stock; any difference, a read that fails, or more vehicles than the bound refuses. Stricter than the report on
 * purpose: it does not net a named manual-journal amount.
 */
export async function estarTieOutProblems(ctx: Ctx, orgId: Id<"organizations">): Promise<string[]> {
  try {
    const stock: Doc<"vehicles">[] = [];
    let rawTotal = 0;
    for (const status of IN_STOCK_STATUSES) {
      const rows = await ctx.db.query("vehicles").withIndex("by_org_status", (q) => q.eq("orgId", orgId).eq("status", status)).take(ESTAR_TIEOUT_MAX_VEHICLES + 1);
      // Count the RAW partition before filtering: filler (sourced or soft-deleted rows) must not push an owned car out of the window.
      rawTotal += rows.length;
      if (rows.length > ESTAR_TIEOUT_MAX_VEHICLES || rawTotal > ESTAR_TIEOUT_MAX_VEHICLES) {
        return [`tie-out evidence truncated: more than ${ESTAR_TIEOUT_MAX_VEHICLES} vehicle rows in stock statuses; refusing`];
      }
      stock.push(...rows.filter((v) => !v.isDeleted && v.sourceType !== "SOURCED"));
    }
    let subledgerMinor = 0;
    for (const vehicle of stock) {
      const cost = await computeVehicleCapitalizedCost(ctx, vehicle);
      if (cost > 0) subledgerMinor += toMinorUnits(cost, SCRUM1082_CURRENCY);
    }
    const ledgerMinor = (await estarLedger(ctx, orgId, Date.now())).inventoryMinor;
    return ledgerMinor === subledgerMinor ? [] : [`the inventory-vs-ledger tie-out does not reconcile: 1400 is ${ledgerMinor}, the vehicles in stock cost ${subledgerMinor}`];
  } catch (error) {
    console.error(error);
    return ["tie-out evidence unavailable: the read failed; refusing"];
  }
}

async function vehicleProblems(ctx: Ctx, orgId: Id<"organizations">, phase: EstarPhase): Promise<string[]> {
  const { retired, kept } = SCRUM1082_TARGETS;
  const problems: string[] = [];
  const row = async (id: string, what: string) => {
    const vehicleId = ctx.db.normalizeId("vehicles", id);
    const vehicle = vehicleId === null ? null : await ctx.db.get(vehicleId);
    if (vehicle === null || vehicle.orgId !== orgId) problems.push(`pin: row ${what} is missing or belongs to another organization`);
    return vehicle;
  };
  const a = await row(retired.vehicleId, "A");
  const b = await row(kept.vehicleId, "B");
  const stockShape = (v: Doc<"vehicles">, what: string, pin: { vin: string; purchasePrice: number }) => {
    if (v.isDeleted === true) problems.push(`pin: row ${what} is deleted`);
    if (v.vin !== pin.vin || v.purchasePrice !== pin.purchasePrice || v.sourceType !== "STOCK") problems.push(`pin: row ${what} VIN, cost or source differs`);
  };
  if (a !== null) {
    stockShape(a, "A", retired);
    const want = phase === "before" ? "AVAILABLE" : "ARCHIVED";
    if (a.status !== want) problems.push(`pin: row A is ${a.status}, expected ${want}`);
    if (a.soldBySaleId !== undefined) problems.push("pin: row A carries a sale");
    if (String(a.openingBalanceDraftId) !== retired.openingBalanceDraftId || a.openingStockImportId !== retired.openingStockImportId ||
        a.openingStockRowId !== retired.openingStockRowId) problems.push("pin: row A is not linked to the pinned opening import and draft");
    const claims = await ctx.db.query("vehicleCommitmentClaims").withIndex("by_org_vehicle_status", (q) => q.eq("orgId", orgId).eq("vehicleId", a._id).eq("status", "ACTIVE")).take(1);
    if (claims.length > 0) problems.push("pin: row A carries a live commitment");
  }
  if (b !== null) {
    stockShape(b, "B", kept);
    if (b.status !== "SOLD" || String(b.soldBySaleId) !== kept.soldBySaleId) problems.push("pin: row B is not SOLD by the pinned deal");
  }
  return problems;
}

type Side = "DEBIT" | "CREDIT";
/** One journal of an event against its pin: POSTED, not reversed, the pinned number, and one 1400 line of the pinned side, amount and vehicle. */
async function journalProblems(
  ctx: Ctx, orgId: Id<"organizations">, event: Doc<"accountingEvents"> | null, pin: { number: string; side: Side; vehicleId: string; what: string },
): Promise<string[]> {
  if (event === null || event.orgId !== orgId) return [`pin: the ${pin.what} event is missing`];
  const journal = event.journalEntryId === undefined ? null : await ctx.db.get(event.journalEntryId);
  if (event.status !== "POSTED" || journal === null || journal.status !== "POSTED" || journal.reversedByJournalEntryId !== undefined) return [`pin: the ${pin.what} journal is not a live POSTED one`];
  if (journal.journalNumber !== pin.number) return [`pin: the ${pin.what} journal is ${journal.journalNumber}, expected ${pin.number}`];
  const inventory = (await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(500)).find((a) => a.systemKey === SYSTEM_KEYS.VEHICLE_INVENTORY);
  const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journal._id)).take(50);
  const fits = lines.some((l) => l.accountId === inventory?._id && String(l.vehicleId) === pin.vehicleId &&
    (pin.side === "DEBIT" ? l.debitMinor === SCRUM1082_TARGETS.amountMinor && l.creditMinor === 0 : l.creditMinor === SCRUM1082_TARGETS.amountMinor && l.debitMinor === 0));
  return fits ? [] : [`pin: the ${pin.what} journal has no ${pin.side} of ${SCRUM1082_TARGETS.amountMinor} on 1400 for the pinned vehicle`];
}

async function historyProblems(ctx: Ctx, orgId: Id<"organizations">): Promise<string[]> {
  const { kept, a1 } = SCRUM1082_TARGETS;
  const problems: string[] = [];
  const acquisitionId = ctx.db.normalizeId("accountingEvents", kept.acquisitionEventId);
  const acquisition = acquisitionId === null ? null : await ctx.db.get(acquisitionId);
  if (acquisition !== null && (acquisition.eventType !== "VEHICLE_ACQUIRED" || acquisition.sourceId !== kept.vehicleId)) problems.push("pin: the acquisition event is not the pinned acquisition of row B");
  problems.push(...await journalProblems(ctx, orgId, acquisition, { number: kept.acquisitionJournalNumber, side: "DEBIT", vehicleId: kept.vehicleId, what: "acquisition" }));
  const saleId = ctx.db.normalizeId("sales", kept.soldBySaleId);
  const sale = saleId === null ? null : await ctx.db.get(saleId);
  if (sale === null || sale.orgId !== orgId || sale.status !== "COMPLETED" || String(sale.vehicleId) !== kept.vehicleId) problems.push("pin: deal 23's sale is not the pinned COMPLETED sale of row B");
  const saleEvent = sale === null ? null : (await ctx.db.query("accountingEvents").withIndex("by_org_event_source_version", (q) =>
    q.eq("orgId", orgId).eq("eventType", "SALE_COMPLETED").eq("sourceType", "sales").eq("sourceId", String(sale._id))).take(5)).find((e) => e.status === "POSTED") ?? null;
  problems.push(...await journalProblems(ctx, orgId, saleEvent, { number: kept.saleJournalNumber, side: "CREDIT", vehicleId: kept.vehicleId, what: "cost of sale" }));
  const item = SCRUM1019_ITEMS.find((candidate) => candidate.id === a1.itemId);
  if (item === undefined) return [...problems, "pin: SCRUM-1019 item A1 is not in the registry"];
  const events = await itemEvents(ctx, orgId, item);
  if (events.apply === null || String(events.apply._id) !== a1.eventId || events.apply.status !== "POSTED" || events.undo !== null) problems.push("pin: A1 is not the pinned POSTED correction, or it was undone");
  else problems.push(...await readBackProblems(ctx, orgId, item, "apply", events.apply));
  return problems;
}

/** Every reason the retirement cannot run (phase "before") or did not land exactly (phase "after"). */
export async function estarProblems(ctx: Ctx, orgId: Id<"organizations">, phase: EstarPhase): Promise<string[]> {
  if (String(orgId) !== SCRUM1082_ORG_ID) return ["this organization is not the one the retirement is pinned to"];
  const { readAt, before, amountMinor, accountingDate } = SCRUM1082_TARGETS;
  const problems = [...await vehicleProblems(ctx, orgId, phase), ...await historyProblems(ctx, orgId)];
  if (!(await checkPostingAllowed(ctx, orgId, accountingDate)).ok) problems.push("pin: the period of the retirement date does not accept a posting");
  const ledger = await estarLedger(ctx, orgId, readAt);
  const want = phase === "before" ? before : { inventoryMinor: before.inventoryMinor - amountMinor, suspenseMinor: before.suspenseMinor + amountMinor };
  if (ledger.inventoryMinor !== want.inventoryMinor) problems.push(`pin: 1400 is ${ledger.inventoryMinor}, expected ${want.inventoryMinor}`);
  if (ledger.suspenseMinor !== want.suspenseMinor) problems.push(`pin: 1900 is ${ledger.suspenseMinor}, expected ${want.suspenseMinor}`);
  problems.push(...await estarTieOutProblems(ctx, orgId));
  return problems;
}
