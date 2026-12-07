/**
 * SCRUM-1023 Phase 1b (owner ruling D follow-up, 2026-11-27): a CANCELLED application whose handover state still says
 * HANDED_OVER. READ-ONLY, pure (it works on rows the manifest already read).
 *
 * Default: the purged application refuses (LIVE_STATE_ROW on financeApplications): a handover is a live fact about a car.
 * The owner may lift that, but ONLY for an exact application id in `approvedLiveRowIds`, AND only when the rows prove the
 * stale handover has no live consequence. If the proof fails the approval is void and the refusal is HANDOVER_LIVE_CONSEQUENCE:
 *  - EVERY vehicle the application names (vehicleId and each vehicleItems entry) must be in the scan and be AVAILABLE, or SOLD to a
 *    PROVEN owning sale (1e-B, owningSaleWhy: the sale soldBySaleId names, the only COMPLETED live sale of the car, created after
 *    the application was cancelled, not its sale, quote or deal); RESERVED and every other status fail safe; an application that
 *    names no vehicle has nothing to prove and refuses;
 *  - no KEPT row of a scanned table may name the application, its deal ids, or the rows that belong to it (a sale, delivery,
 *    custody or handover row, and the vehicle itself, which would carry the customer or a sale owner);
 *  - no POSTED event that names them may be un-reversed (a complete reversed pair is history, not a live effect).
 * The approved overrides are itemized (application, vehicle, vehicle status seen; for a SOLD vehicle the owning sale id and whether it has the
 * application's customer) so the owner approves what he can see.
 */
import type { ManifestRefusal, PurgeSet, Row, TokenIndex } from "./purgeSurvivors";
import { PURGE_AUDIT_SUBJECT } from "./purgeImpactMap";

export interface HandoverVehicle {
  vehicleId: string;
  status: string;
  /** A SOLD vehicle proven harmless (1e-B): the sale that owns it, read from the database. */
  owningSaleId?: string;
  /** A SOLD vehicle proven harmless: whether the owning sale has the application's customer, itemized so the owner sees it. */
  sameCustomerAsOwningSale?: boolean;
}

export interface HandoverOverride {
  applicationId: string;
  vehicleId: string | null;
  vehicleStatus: string;
  /** Every vehicle the application names (vehicleId and each vehicleItems entry), with the status read. */
  vehicles: HandoverVehicle[];
  /** Empty when the stale handover was proven harmless; otherwise why it was not. */
  liveConsequences: string[];
}

const TABLE = "financeApplications";
const isHandedOver = (r: Row): boolean => r.handoverStatus === "HANDED_OVER" || typeof r.vehicleHandoverAt === "number";

/** The ids that stand for this application's deal: itself, the purged ids it names, and the purged rows that name it. */
function dealIds(app: Row, set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex): Set<string> {
  const names = new Set<string>([app._id]);
  for (const t of tok.of(app)) if (set.has(t)) names.add(t);
  for (const [table, rows] of tableRows) {
    if (table in PURGE_AUDIT_SUBJECT) continue;
    for (const row of rows) if (set.has(row._id) && tok.of(row).includes(app._id)) names.add(row._id);
  }
  return names;
}

/** Code-unit order (what a bare `sort()` gave): table names are camelCase, so the order must not depend on the locale. */
const byCodeUnit = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

/** Every vehicle the application names: `vehicleId` and each `vehicleItems` entry (multi-vehicle applications), once each. */
function namedVehicleIds(app: Row): string[] {
  const items = Array.isArray(app.vehicleItems) ? (app.vehicleItems as Array<{ vehicleId?: unknown }>) : [];
  const ids = [app.vehicleId, ...items.map((i) => i?.vehicleId)].filter((id): id is string => typeof id === "string");
  return [...new Set(ids)].toSorted(byCodeUnit);
}

/**
 * Why a SOLD vehicle is nevertheless no live consequence of the stale handover (SCRUM-1023 1e-B). Every condition is judged from
 * the rows the run read; each failure is named, and ANY failure keeps HANDOVER_LIVE_CONSEQUENCE. The owning sale is the row that
 * `vehicle.soldBySaleId` names, and it must be the ONLY completed, live sale of this vehicle, created (`_creationTime`, never the
 * operator-entered `saleDate`) after the application was cancelled, and unrelated to the application (not its sale, not its quote,
 * not its deal). A different customer is NOT required: the same customer's earlier cancelled attempt is itemized instead
 * (`sameCustomerAsOwningSale`) so the owner sees it. The scan has no index on sales by vehicle, so the sales the manifest already
 * read (one bounded read of the table, OVER_BOUND when it does not fit) are searched in memory: no extra database read.
 */
function owningSaleWhy(app: Row, vehicle: Row, sales: ReadonlyMap<string, Row>, set: PurgeSet): { why: string[]; sale?: Row } {
  const id = vehicle._id;
  const soldBy = vehicle.soldBySaleId;
  if (typeof soldBy !== "string") return { why: [`soldBySaleId is absent, so no sale owns the vehicle ${id}`] };
  const sale = sales.get(soldBy);
  if (!sale) return { why: [`the sale ${soldBy} that owns the vehicle ${id} was not read (missing, or in another organization: only this organization's sales are read)`] };
  const why: string[] = [];
  if (sale.vehicleId !== id) why.push(`the sale ${soldBy} does not name this vehicle as its vehicleId (a tradeInVehicleId never counts)`);
  if (sale.status !== "COMPLETED") why.push(`the sale ${soldBy} is not COMPLETED (${String(sale.status)})`);
  if (sale.isDeleted === true) why.push(`the sale ${soldBy} is deleted`);
  if (set.has(sale._id)) why.push(`the sale ${soldBy} is in the purge`);
  const others = [...sales.values()].filter((s) => s._id !== sale._id && s.vehicleId === id && s.status === "COMPLETED" && s.isDeleted !== true);
  if (others.length > 0) why.push(`the sale ${soldBy} is not the only COMPLETED sale of this vehicle (${others.length} more)`);
  const cancelledAt = app.cancelledAt;
  if (typeof cancelledAt !== "number") why.push("the application has no cancelledAt, so the order of cancellation and sale cannot be proven");
  else if (typeof sale._creationTime !== "number" || !(sale._creationTime > cancelledAt)) why.push(`the sale ${soldBy} was created before the application was cancelled (compared by creation time, never saleDate)`);
  if (sale.applicationId === app._id) why.push(`the sale ${soldBy} names this application (applicationId)`);
  if (app.finalizedSaleId === sale._id) why.push(`the application's finalizedSaleId is the sale ${soldBy}`);
  if (typeof sale.quoteId === "string" && sale.quoteId === app.quoteId) why.push(`the sale ${soldBy} is on the application's quote`);
  if (typeof sale.dealId === "string" && sale.dealId === app.dealId) why.push(`the sale ${soldBy} shares the application's deal`);
  return { why, sale };
}

/** One named vehicle: its itemized state, and why that state is not proof of "no live consequence" (empty when AVAILABLE or SOLD to a proven owner). */
function vehicleWhy(
  id: string, vehicle: Row | undefined, app: Row, customer: string | null, tok: TokenIndex, sales: ReadonlyMap<string, Row>, set: PurgeSet,
): { entry: HandoverVehicle; why: string[] } {
  if (!vehicle) return { entry: { vehicleId: id, status: "NOT_READ" }, why: [`the vehicle ${id} was not read, so its state cannot be proven`] };
  const status = String(vehicle.status);
  const entry: HandoverVehicle = { vehicleId: id, status };
  const why: string[] = [];
  if (status === "SOLD") {
    const owner = owningSaleWhy(app, vehicle, sales, set);
    if (owner.why.length > 0) why.push(`the vehicle ${id} is SOLD, not AVAILABLE, and its owning sale is not proven: ${owner.why.join("; ")}`);
    else if (owner.sale) {
      entry.owningSaleId = owner.sale._id;
      entry.sameCustomerAsOwningSale = customer !== null && owner.sale.customerId === customer;
    }
  } else if (status !== "AVAILABLE") why.push(`the vehicle ${id} is ${status}, not AVAILABLE`);
  if (customer && tok.of(vehicle).includes(customer)) why.push(`the vehicle row ${id} names this application's customer`);
  return { entry, why };
}

/** What the vehicle rows prove: each named vehicle's status as read, and why that state is not a proof. No vehicle fails closed. */
function vehicleFindings(
  app: Row, set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex,
): { vehicles: HandoverVehicle[]; vehicleStatus: string; why: string[] } {
  const ids = namedVehicleIds(app);
  if (ids.length === 0) return { vehicles: [], vehicleStatus: "NO_VEHICLE", why: ["the application names no vehicle, so no vehicle state can be proven"] };
  const rows = new Map((tableRows.get("vehicles") ?? []).map((v) => [v._id, v]));
  const sales = new Map((tableRows.get("sales") ?? []).map((s) => [s._id, s]));
  const customer = typeof app.customerId === "string" ? app.customerId : null;
  const judged = ids.map((id) => vehicleWhy(id, rows.get(id), app, customer, tok, sales, set));
  const vehicles = judged.map((j) => j.entry);
  const primary = typeof app.vehicleId === "string" ? app.vehicleId : ids[0];
  const vehicleStatus = vehicles.find((v) => v.vehicleId === primary)?.status ?? "NOT_READ";
  return { vehicles, vehicleStatus, why: judged.flatMap((j) => j.why) };
}/** Tables (code-unit order) holding a KEPT row that names the application or its deal. */
function keptTablesNaming(names: ReadonlySet<string>, set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex): string[] {
  const tables: string[] = [];
  for (const [table, rows] of tableRows) {
    if (table in PURGE_AUDIT_SUBJECT) continue;
    if (rows.some((r) => !set.has(r._id) && tok.of(r).some((t) => names.has(t)))) tables.push(table);
  }
  return tables.toSorted(byCodeUnit);
}

/** POSTED accounting events (a reversal's own event excluded) that name the application or its deal. */
function livePostedEvents(names: ReadonlySet<string>, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex): number {
  return (tableRows.get("accountingEvents") ?? []).filter((e) =>
    e.status === "POSTED" && e.eventType !== "JOURNAL_REVERSAL" && tok.of(e).some((t) => names.has(t))).length;
}

function consequences(app: Row, set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex): { vehicles: HandoverVehicle[]; vehicleStatus: string; why: string[] } {
  const { vehicles, vehicleStatus, why } = vehicleFindings(app, set, tableRows, tok);
  const names = dealIds(app, set, tableRows, tok);
  const keptTables = keptTablesNaming(names, set, tableRows, tok);
  if (keptTables.length > 0) why.push(`a kept row names the application or its deal (${keptTables.join(", ")})`);
  const live = livePostedEvents(names, tableRows, tok);
  if (live > 0) why.push(`${live} POSTED un-reversed accounting event(s) name the application or its deal`);
  return { vehicles, vehicleStatus, why };
}

export function checkHandover(
  set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, approvedLiveRowIds: ReadonlyArray<string>, out: ManifestRefusal[], settled: Set<string> = new Set<string>(),
): HandoverOverride[] {
  const purged = set.byTable.get(TABLE);
  if (!purged) return [];
  const approved = new Set(approvedLiveRowIds);
  const overrides: HandoverOverride[] = [];
  let unapproved = 0;
  let unproven = 0;
  for (const app of (tableRows.get(TABLE) ?? []).filter((r) => purged.has(r._id) && isHandedOver(r))) {
    if (!approved.has(app._id)) { unapproved += 1; continue; }
    settled.add(app._id);
    const { vehicles, vehicleStatus, why } = consequences(app, set, tableRows, tok);
    if (why.length > 0) unproven += 1;
    overrides.push({ applicationId: app._id, vehicleId: typeof app.vehicleId === "string" ? app.vehicleId : null, vehicleStatus, vehicles, liveConsequences: why });
  }
  if (unapproved > 0) {
    out.push({ code: "LIVE_STATE_ROW", table: TABLE, detail: "a purged application records that its vehicle was handed over: only an owner-approved id may be purged in that state", count: unapproved });
  }
  if (unproven > 0) {
    out.push({ code: "HANDOVER_LIVE_CONSEQUENCE", table: TABLE, detail: "an approved handed-over application still has a live consequence (vehicle not AVAILABLE or tied to it, a kept row names it, or a POSTED un-reversed event): the approval cannot cover it", count: unproven });
  }
  return overrides.toSorted((a, b) => a.applicationId.localeCompare(b.applicationId));
}
