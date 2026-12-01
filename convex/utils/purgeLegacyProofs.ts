/**
 * SCRUM-1023 Phase 1d: proofs for the legacy money rows of a purged deposit root, and the report guard of a KEPT deposit.
 * These run whether or not the owner approved the row id (`approvedLiveRowIds` only lifts the live-state refusal; it never proves).
 *
 * Review round 3 (B3): every purged `canonicalPayments` and `transactions` row must be OWNED by a purged root through a typed binding
 * (`purgePaymentOwnership.ts`); a row no root claims refuses, approved or not.
 *
 *  - `transactions` (legacy cashflow, feeds the profit and loss report): every purged row is bound by its typed `depositId` (a purged deposit
 *    ROOT, category DEPOSIT), `saleId` or `expenseId` (a purged root); it names no money row (deposit, hold, sale, expense, event, journal, ...)
 *    outside the purge, and a hold only of its own deposit; its customer is its owner's; the live IN rows and the live OUT rows of a deposit
 *    each sum to the deposit amount in minor units (several OUT rows are allowed).
 *  - SETTLED/live `canonicalPayments` of a deposit root: exactly one IN, the deposit's own `canonicalPaymentId`; OUT rows sum to the amount;
 *    same currency; SETTLED; every accountingEvent and original/reversal link inside the purge.
 *  - a purged `transactions` row is mapped to its accounting period; an unknown period or one that is not OPEN refuses, and the
 *    purged legacy rows are listed per period.
 *  - report guard (convex/reports.ts keeps a legacy deposit receipt out of revenue because a depositApplications row or a
 *    forfeiture names it): purging such a row while its deposit is KEPT would put the receipt back into revenue, so every IN
 *    DEPOSIT transaction of that deposit must be excludedFromRevenue or deleted.
 */
import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { LIVE_APPLICATION_STATUSES } from "./depositApplications";
import type { ReadBudget } from "./purgeBudget";
import { moneyKindOf, ownPayments, transactionNamesForeign } from "./purgePaymentOwnership";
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
  const saleRoots = new Map((tableRows.get("sales") ?? []).filter((s) => set.rootIds.has(s._id)).map((s) => [s._id, s]));
  const purged = (tableRows.get("transactions") ?? []).filter((t) => set.has(t._id));
  const kindOf = moneyKindOf(tableRows);
  const holdOwner = new Map((tableRows.get("depositVehicleHolds") ?? []).map((h) => [h._id, text(h.depositId)]));
  let stray = 0;
  let outside = 0;
  const byRoot = new Map<string, Row[]>();
  for (const t of purged) {
    const dep = text(t.depositId);
    const sale = text(t.saleId);
    const owner = roots.get(dep) ?? saleRoots.get(sale);
    const expenseOwned = set.rootIds.has(text(t.expenseId)) && owner === undefined;
    // Allow-list: a row is owned only by a typed binding to a purged root (a deposit row must also be category DEPOSIT). A row that joined by closure
    // through an id in its text and carries no such field is claimed by nothing and refuses, approved or not.
    const unowned = owner === undefined && !expenseOwned;
    const badDeposit = dep !== "" && (!roots.has(dep) || t.category !== "DEPOSIT");
    const customerOk = t.customerId === undefined || (owner !== undefined && t.customerId === owner.customerId);
    if (unowned || badDeposit || !customerOk || transactionNamesForeign(t, dep, set, tok, kindOf, holdOwner)) { stray += 1; continue; }
    if ((typeof t.saleId === "string" && !set.has(t.saleId)) || (typeof t.expenseId === "string" && !set.has(t.expenseId))) outside += 1;
    if (dep !== "") byRoot.set(dep, [...(byRoot.get(dep) ?? []), t]);
  }
  refuse(out, "DEPOSIT_TRACE_PROOF", "transactions", "a purged legacy transaction is claimed by no purged root (typed depositId, saleId or expenseId), names a money row that stays or a hold of another deposit, or carries another customer", stray);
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

function checkPayments(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex, out: ManifestRefusal[]): void {
  // Ownership first: a payment no root claims, two roots claim, or that fails the ownership checks is counted here (the allow-list).
  const owned = ownPayments(set, tableRows, tok);
  let bad = owned.refused;
  for (const dep of purgedRoots(set, tableRows)) {
    const payments = owned.byRoot.get(dep._id) ?? [];
    if (payments.length === 0) continue;
    const ins = payments.filter((p) => p.direction === "IN");
    const outSum = payments.filter((p) => p.direction === "OUT").reduce((a, p) => a + (typeof p.amountMinor === "number" ? p.amountMinor : NaN), 0);
    // The deposit writers (depositRecording.ts, depositHelpers.ts) never set accountingEventId on a deposit payment, so ABSENT is the normal
    // shape; when present it must be in the purge (ownPayments). The ledger binding of the deposit's money is proven by proveDeposit (purgeRootProofs.ts).
    const ok = ins.length === 1 && ins[0]._id === dep.canonicalPaymentId && outSum === dep.amountMinor
      && payments.every((p) => p.currency === dep.currency && p.status === "SETTLED");
    if (!ok) bad += 1;
  }
  refuse(out, "DEPOSIT_TRACE_PROOF", "canonicalPayments", "a purged canonical payment is claimed by no purged root, or the payments of a deposit are not exactly one SETTLED IN (the deposit's own) and OUT rows summing to its amount, in its currency, with every event and link in the purge", bad);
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

/**
 * A purged depositApplications row of a KEPT deposit whose status is LIVE (the reader's own set, `LIVE_APPLICATION_STATUSES`,
 * summed by `liveAppliedMinorForDeposit`) would change that deposit's live applied amount: it refuses, with no approval input.
 * Only a row outside that sum (REVERSED) may leave, and then `checkKeptDepositReportGuard` still judges the report.
 */
export function checkLiveApplicationOnKeptDeposit(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, out: ManifestRefusal[]): void {
  const keptDeposits = new Set((tableRows.get("deposits") ?? []).filter((d) => !set.has(d._id)).map((d) => d._id));
  const live = (tableRows.get("depositApplications") ?? []).filter((a) => set.has(a._id) && keptDeposits.has(text(a.depositId)) && LIVE_APPLICATION_STATUSES.has(text(a.status)));
  refuse(out, "LIVE_APPLICATION_ON_KEPT_DEPOSIT", "depositApplications", "a purged deposit application is still APPLIED or REVERSING on a KEPT deposit: deleting it would change the deposit's live applied amount, and no approval lifts this", live.length);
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
