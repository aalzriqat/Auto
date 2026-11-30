/**
 * SCRUM-1023 Phase 1d: proofs for the legacy money rows of a purged deposit root, and the report guard of a KEPT deposit.
 * These run whether or not the owner approved the row id (`approvedLiveRowIds` only lifts the live-state refusal; it never proves).
 *
 *  - `transactions` (legacy cashflow, feeds the profit and loss report): every purged row that names a deposit names a purged
 *    deposit ROOT, has category DEPOSIT, names no sale or expense outside the set, and the live IN rows and the live OUT rows
 *    each sum to the deposit amount in minor units (several OUT rows are allowed).
 *  - SETTLED/live `canonicalPayments` of a root: exactly one IN, the deposit's own `canonicalPaymentId`; OUT rows sum to the amount;
 *    same currency; SETTLED; every accountingEventId and original/reversal link inside the purge.
 *  - a purged `transactions` row is mapped to its accounting period; an unknown period or one that is not OPEN refuses, and the
 *    purged legacy rows are listed per period.
 *  - report guard (convex/reports.ts keeps a legacy deposit receipt out of revenue because a depositApplications row or a
 *    forfeiture names it): purging such a row while its deposit is KEPT would put the receipt back into revenue, so every IN
 *    DEPOSIT transaction of that deposit must be excludedFromRevenue or deleted.
 */
import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import type { ReadBudget } from "./purgeBudget";
import type { ManifestRefusal, PurgeSet, Row, TokenIndex } from "./purgeSurvivors";

export interface LegacyPeriodRows { periodId: string; status: string; transactionIds: string[] }

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const refuse = (out: ManifestRefusal[], code: ManifestRefusal["code"], table: string, detail: string, count = 1): void => {
  if (count > 0) out.push({ code, table, detail, count });
};

function purgedRoots(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>): Row[] {
  return (tableRows.get("deposits") ?? []).filter((d) => set.rootIds.has(d._id));
}

/** minor units of a major-unit number, with the deposit's own scale (amountMinor / amount). */
function minorOf(dep: Row, major: unknown): number | null {
  if (typeof major !== "number" || typeof dep.amount !== "number" || typeof dep.amountMinor !== "number" || dep.amount === 0) return null;
  return Math.round(major * (dep.amountMinor / dep.amount));
}

function checkTransactions(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, out: ManifestRefusal[]): void {
  const roots = new Map(purgedRoots(set, tableRows).map((d) => [d._id, d]));
  const purged = (tableRows.get("transactions") ?? []).filter((t) => set.has(t._id));
  const depositIds = new Set((tableRows.get("deposits") ?? []).map((d) => d._id));
  let stray = 0;
  let outside = 0;
  const byRoot = new Map<string, Row[]>();
  for (const t of purged) {
    const dep = text(t.depositId);
    // A row is a deposit row when its `depositId` says so OR any of its text names a deposit: a row that joined by closure through a deposit
    // id in another field must fail here, never be skipped. A row that names a deposit other than its own refuses too.
    const named = tok.of(t).filter((id) => depositIds.has(id) && id !== dep);
    if (dep === "" && named.length === 0) continue;
    if (dep === "" || named.length > 0 || !roots.has(dep) || t.category !== "DEPOSIT") { stray += 1; continue; }
    if ((typeof t.saleId === "string" && !set.has(t.saleId)) || (typeof t.expenseId === "string" && !set.has(t.expenseId))) outside += 1;
    byRoot.set(dep, [...(byRoot.get(dep) ?? []), t]);
  }
  refuse(out, "DEPOSIT_TRACE_PROOF", "transactions", "a purged legacy transaction names a deposit that is not a purged root, or is not category DEPOSIT", stray);
  refuse(out, "DEPOSIT_TRACE_PROOF", "transactions", "a purged legacy deposit transaction names a sale or expense that stays", outside);
  let unbalanced = 0;
  for (const [id, rows] of byRoot) {
    const dep = roots.get(id)!;
    const live = rows.filter((r) => r.isDeleted !== true);
    if (live.length === 0) continue;
    const sum = (type: string): number | null => {
      const parts = live.filter((r) => r.type === type).map((r) => minorOf(dep, r.amount));
      return parts.includes(null) ? null : parts.reduce<number>((a, p) => a + (p ?? 0), 0);
    };
    if (sum("IN") !== dep.amountMinor || sum("OUT") !== dep.amountMinor) unbalanced += 1;
  }
  refuse(out, "DEPOSIT_TRACE_PROOF", "transactions", "the live IN rows or the live OUT rows of a deposit do not each sum to the deposit amount", unbalanced);
}

/**
 * Every purged canonical payment that NAMES the deposit: it is the deposit's own `canonicalPaymentId`, its event names the deposit, or its
 * row names the deposit or one of the deposit's vehicle holds (a slice refund names the HOLD: `Deposit slice refund <holdId>`, depositHelpers.ts).
 * Naming is never narrowed by a filter: a payment of ANOTHER customer that names the deposit is counted here and FAILS the proof in
 * `checkPayments` (B2); dropping it from the list would let it join by closure unproven.
 */
function paymentsOfRoot(dep: Row, set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex): Row[] {
  const events = new Map((tableRows.get("accountingEvents") ?? []).map((e) => [e._id, e]));
  const holds = new Set((tableRows.get("depositVehicleHolds") ?? []).filter((h) => h.depositId === dep._id).map((h) => h._id));
  return (tableRows.get("canonicalPayments") ?? []).filter((p) => {
    if (!set.has(p._id)) return false;
    const event = events.get(text(p.accountingEventId));
    // The writers bind a deposit payment to its deposit by `externalReference` (`Deposit <id>`, `Deposit refund <id>`), not by an event.
    return p._id === dep.canonicalPaymentId || (event !== undefined && tok.of(event).includes(dep._id)) || tok.of(p).some((t) => t === dep._id || holds.has(t));
  });
}

const DEPOSIT_REFERENCE = /^Deposit (?:refund |slice refund )?([0-9A-Za-z;]+)$/;

/**
 * The generalisation of B2 (every manifest row is PROVEN to belong only to the purged test roots, not merely approved by id): a purged canonical
 * payment that is deposit-shaped (it is some deposit's own payment, its `externalReference` is a deposit trace, or it names a deposit or a hold)
 * must name ONLY purged deposit roots, and a reference that names nothing this run can resolve to a purged root refuses. Naming a root is
 * the claim `paymentsOfRoot` proves, so a payment that names a kept deposit, an unknown id or a hold of a kept deposit is claimed by no proof.
 */
function unclaimedPayments(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex): number {
  const deposits = tableRows.get("deposits") ?? [];
  const holdOwner = new Map((tableRows.get("depositVehicleHolds") ?? []).map((h) => [h._id, text(h.depositId)]));
  let unclaimed = 0;
  for (const p of tableRows.get("canonicalPayments") ?? []) {
    if (!set.has(p._id)) continue;
    const tokens = tok.of(p);
    const named = new Set<string>();
    for (const d of deposits) {
      if (d.canonicalPaymentId === p._id || tokens.includes(d._id)) named.add(d._id);
    }
    for (const t of tokens) {
      const owner = holdOwner.get(t);
      if (owner !== undefined) named.add(owner);
    }
    const match = DEPOSIT_REFERENCE.exec(text(p.externalReference));
    const resolved = match ? (holdOwner.get(match[1]) ?? match[1]) : "";
    const referenceBad = match !== null && !(set.rootIds.has(resolved) && deposits.some((d) => d._id === resolved));
    if (referenceBad || [...named].some((id) => !set.rootIds.has(id))) unclaimed += 1;
  }
  return unclaimed;
}

function checkPayments(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, out: ManifestRefusal[]): void {
  let bad = 0;
  for (const dep of purgedRoots(set, tableRows)) {
    const payments = paymentsOfRoot(dep, set, tableRows, tok);
    if (payments.length === 0) continue;
    const ins = payments.filter((p) => p.direction === "IN");
    const outs = payments.filter((p) => p.direction === "OUT");
    const outSum = outs.reduce((a, p) => a + (typeof p.amountMinor === "number" ? p.amountMinor : NaN), 0);
    const linksIn = (p: Row): boolean => [p.originalPaymentId, p.reversalPaymentId].every((id) => id === undefined || (typeof id === "string" && set.has(id)));
    // The deposit writers (depositRecording.ts, depositHelpers.ts) never set accountingEventId on a deposit payment, so ABSENT is the normal
    // shape; when present it must be in the purge. The ledger binding of the deposit's money is proven by proveDeposit (purgeRootProofs.ts).
    const eventIn = (p: Row): boolean => p.accountingEventId === undefined || (typeof p.accountingEventId === "string" && set.has(p.accountingEventId));
    const ok = ins.length === 1 && ins[0]._id === dep.canonicalPaymentId && outSum === dep.amountMinor
      && payments.every((p) => p.customerId === dep.customerId && p.currency === dep.currency && p.status === "SETTLED" && eventIn(p) && linksIn(p));
    if (!ok) bad += 1;
  }
  bad += unclaimedPayments(set, tableRows, tok);
  refuse(out, "DEPOSIT_TRACE_PROOF", "canonicalPayments", "the canonical payments of a deposit are not exactly one SETTLED IN (the deposit's own) and OUT rows summing to its amount, in its currency, with every event and link in the purge", bad);
}

export function checkDepositLegacyProofs(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, out: ManifestRefusal[]): void {
  checkTransactions(set, tableRows, tok, out);
  checkPayments(set, tableRows, tok, out);
}

/** Maps every purged legacy transaction to its period by the period boundaries (read once, charged). */
export async function checkLegacyPeriods(
  ctx: QueryCtx, orgId: Id<"organizations">, budget: ReadBudget, set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, out: ManifestRefusal[], cap: number,
): Promise<LegacyPeriodRows[]> {
  const purged = (tableRows.get("transactions") ?? []).filter((t) => set.has(t._id));
  if (purged.length === 0) return [];
  if (!budget.reserve(1)) { refuse(out, "OVER_BOUND", "accountingPeriods", "the read budget was exhausted"); return []; }
  const limit = Math.min(cap + 1, Math.max(1, budget.room()));
  const periods = await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", orgId)).take(limit);
  budget.record(periods.length);
  // A read that filled a limit smaller than cap + 1 may have been cut short by the budget: it is not a complete period list.
  const truncated = periods.length === limit && limit < cap + 1;
  if (periods.length > cap || budget.exhausted || truncated) { refuse(out, "OVER_BOUND", "accountingPeriods", "too many accounting periods to map legacy rows completely"); return []; }
  const listed = new Map<string, LegacyPeriodRows>();
  let unknown = 0;
  let notOpen = 0;
  for (const t of purged) {
    const period = periods.find((p) => typeof t.date === "number" && p.startDate <= t.date && t.date <= p.endDate);
    if (!period) { unknown += 1; continue; }
    if (period.status !== "OPEN") notOpen += 1;
    const entry = listed.get(period._id) ?? { periodId: period._id, status: period.status, transactionIds: [] };
    entry.transactionIds.push(t._id);
    listed.set(period._id, entry);
  }
  refuse(out, "PERIOD_UNKNOWN", "transactions", "a purged legacy transaction falls in no accounting period", unknown);
  refuse(out, "CLOSED_PERIOD", "transactions", "a purged legacy transaction is in a period that is not OPEN", notOpen);
  return [...listed.values()].map((e) => ({ ...e, transactionIds: e.transactionIds.toSorted((a, b) => a.localeCompare(b)) })).toSorted((a, b) => a.periodId.localeCompare(b.periodId));
}

/** A purged depositApplications row or DEPOSIT_FORFEITED event of a KEPT deposit: the deposit's IN receipts must already be out of revenue. */
export function checkKeptDepositReportGuard(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, out: ManifestRefusal[]): void {
  const keptDeposits = new Set((tableRows.get("deposits") ?? []).filter((d) => !set.has(d._id)).map((d) => d._id));
  const named = new Set<string>();
  for (const a of tableRows.get("depositApplications") ?? []) if (set.has(a._id) && keptDeposits.has(text(a.depositId))) named.add(text(a.depositId));
  for (const e of tableRows.get("accountingEvents") ?? []) {
    if (!set.has(e._id) || e.eventType !== "DEPOSIT_FORFEITED") continue;
    for (const t of tok.of(e)) if (keptDeposits.has(t)) named.add(t);
  }
  if (named.size === 0) return;
  const exposed = new Set<string>();
  for (const t of tableRows.get("transactions") ?? []) {
    if (t.type === "IN" && t.category === "DEPOSIT" && named.has(text(t.depositId)) && t.excludedFromRevenue !== true && t.isDeleted !== true) exposed.add(text(t.depositId));
  }
  refuse(out, "KEPT_DEPOSIT_REPORT_SHIFT", "transactions", "a purged deposit application or forfeiture names a KEPT deposit whose legacy receipt is not excluded from revenue: purging it would put the receipt back into reported revenue", exposed.size);
}
