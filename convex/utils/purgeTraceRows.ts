/**
 * SCRUM-1023 Phase 1d: the trace rows of a purged deposit root. READ-ONLY, pure (rows the manifest already read).
 *
 * `collectionPayments`, `depositRequests` and `paymentVouchers` stay REFUSE_IF_REFERENCED. Naming an exact id in
 * `approvedTraceIds` is only an OVERLAY: a listed row joins the purge set (inside the closure fixpoint) when this module
 * PROVES it belongs to nothing but a purged deposit root; a row that is not listed stays a surviving reference, and a
 * listed row that is not proven refuses TRACE_ROW_NOT_PURGEABLE. An approval is never the proof.
 *
 * Proof of one row (all must hold): same organization; bound to a purged deposit ROOT (voucher.depositId; a CONFIRMED
 * request whose confirmedDepositId is the root; a collection payment through the canonical payment of the root or through
 * its `Deposit ...` reference text); every id field has a rule in PURGE_TRACE_FIELD_RULES (pinned against the schema by the
 * census), so a field nobody ruled on cannot hide a link; money equals the deposit's in minor units.
 */
import type { ManifestRefusal, PurgeSet, Row, TokenIndex } from "./purgeSurvivors";

export const TRACE_TABLES = ["paymentVouchers", "depositRequests", "collectionPayments"] as const;

/** absent: must not be set. sameAsDeposit: absent or equal to the deposit's value. purged: must be a purged id. benign: a user or branch id. */
export type TraceFieldRule = "absent" | "sameAsDeposit" | "purged" | "benign";

export const PURGE_TRACE_FIELD_RULES: Readonly<Record<string, Readonly<Record<string, TraceFieldRule>>>> = {
  paymentVouchers: { orgId: "benign", depositId: "purged", customerId: "sameAsDeposit", issuedBy: "benign" },
  depositRequests: {
    orgId: "benign", quoteId: "sameAsDeposit", customerId: "sameAsDeposit", vehicleId: "sameAsDeposit", requestedBy: "benign", resolvedBy: "benign", confirmedDepositId: "purged",
  },
  collectionPayments: {
    orgId: "benign", bankAccountId: "absent", branchId: "benign", receivableId: "absent", customerId: "sameAsDeposit", vehicleId: "sameAsDeposit",
    saleId: "absent", chequeId: "absent", canonicalPaymentId: "purged", paymentAllocationId: "absent", reconciliationId: "absent",
    cashierId: "benign", voidedBy: "benign",
  },
};

export interface TraceView {
  orgId: string;
  set: PurgeSet;
  tableRows: ReadonlyMap<string, Row[]>;
  tok: TokenIndex;
  deposits: ReadonlyMap<string, Row>;
  canonical: ReadonlyMap<string, Row>;
  holds: ReadonlyMap<string, Row>;
  events: ReadonlyMap<string, Row>;
}

const byId = (rows: Row[] | undefined): Map<string, Row> => new Map((rows ?? []).map((r) => [r._id, r]));

export function traceView(orgId: string, set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, tok: TokenIndex): TraceView {
  return {
    orgId, set, tableRows, tok, deposits: byId(tableRows.get("deposits")), canonical: byId(tableRows.get("canonicalPayments")),
    holds: byId(tableRows.get("depositVehicleHolds")), events: byId(tableRows.get("accountingEvents")),
  };
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const isPurgedRoot = (tv: TraceView, id: string): boolean => id !== "" && tv.set.rootIds.has(id) && tv.deposits.has(id);

/** The first reason a row's id fields break its rules, or null. `dep` is the deposit the row is bound to. */
function fieldWhy(table: string, row: Row, dep: Row, tv: TraceView): string | null {
  for (const [field, rule] of Object.entries(PURGE_TRACE_FIELD_RULES[table] ?? {})) {
    const value = row[field];
    if (rule === "benign" || (rule === "sameAsDeposit" && (value === undefined || value === dep[field]))) continue;
    if (rule === "absent" && value === undefined) continue;
    if (rule === "purged" && typeof value === "string" && tv.set.has(value)) continue;
    if (rule === "purged" && value === undefined) continue;
    return `${field} breaks its rule (${rule})`;
  }
  return null;
}

/** The deposit root a collection payment is bound to (through its canonical payment, or the `Deposit ...` reference), or why not. */
function collectionDeposit(row: Row, tv: TraceView): { dep: Row | null; why: string | null } {
  const payment = tv.canonical.get(text(row.canonicalPaymentId));
  if (!payment || !tv.set.has(payment._id)) return { dep: null, why: "its canonical payment is missing or not in the purge" };
  const event = tv.events.get(text(payment.accountingEventId));
  const byPayment = [...tv.deposits.values()].filter((d) => isPurgedRoot(tv, d._id)
    && (d.canonicalPaymentId === payment._id || (event !== undefined && tv.tok.of(event).includes(d._id))));
  const reference = text(row.reference);
  const match = /^Deposit (?:refund |slice refund )?([0-9A-Za-z;]+)$/.exec(reference);
  if (reference !== "" && !match) return { dep: null, why: "its reference text is not a deposit trace" };
  const named = match ? tv.holds.get(match[1])?.depositId ?? match[1] : "";
  if (match && !isPurgedRoot(tv, text(named))) return { dep: null, why: "its reference names a deposit that is not a purged root" };
  const dep = match ? tv.deposits.get(text(named)) : byPayment[0];
  if (!dep) return { dep: null, why: "it is not bound to a purged deposit root" };
  if (byPayment.length > 0 && !byPayment.includes(dep)) return { dep: null, why: "its reference and its canonical payment name different deposits" };
  return { dep, why: null };
}

function moneyWhy(table: string, row: Row, dep: Row, tv: TraceView): string | null {
  if (table === "collectionPayments") {
    const payment = tv.canonical.get(text(row.canonicalPaymentId));
    if (!payment || typeof row.amount !== "number" || typeof payment.scale !== "number") return "its amount cannot be checked against its canonical payment";
    if (row.status !== "POSTED") return "a collection payment that is not POSTED is not proven";
    if (payment.cashierSessionId !== undefined) return "its canonical payment belongs to a cashier session";
    if (payment.currency !== dep.currency) return "its canonical payment currency differs from the deposit's";
    if (Math.round(row.amount * 10 ** payment.scale) !== payment.amountMinor) return "its amount differs from its canonical payment";
    const slice = /^Deposit slice refund /.test(text(row.reference));
    const whole = payment.amountMinor === dep.amountMinor;
    return whole || (slice && typeof dep.amountMinor === "number" && typeof payment.amountMinor === "number" && payment.amountMinor <= dep.amountMinor) ? null : "its amount differs from the deposit's";
  }
  if (row.amountMinor !== dep.amountMinor || row.currency !== dep.currency) return "its amount or currency differs from the deposit's";
  return null;
}

/** Why a trace row cannot be proven to belong only to a purged deposit root (null = proven). */
export function traceWhy(table: string, row: Row, tv: TraceView): string | null {
  if (row.orgId !== tv.orgId) return "the row belongs to another organization";
  let dep: Row | null | undefined;
  if (table === "paymentVouchers") dep = isPurgedRoot(tv, text(row.depositId)) ? tv.deposits.get(text(row.depositId)) : null;
  else if (table === "depositRequests") dep = row.status === "CONFIRMED" && isPurgedRoot(tv, text(row.confirmedDepositId)) ? tv.deposits.get(text(row.confirmedDepositId)) : null;
  else {
    const found = collectionDeposit(row, tv);
    if (found.why) return found.why;
    dep = found.dep;
  }
  if (!dep) return "the row is not bound to a purged deposit root";
  return fieldWhy(table, row, dep, tv) ?? moneyWhy(table, row, dep, tv);
}

/** Inside the closure fixpoint: a listed, proven trace row joins. Returns true when the set grew. */
export function joinTraceRows(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, listed: ReadonlySet<string>, tv: TraceView): boolean {
  let grew = false;
  for (const table of TRACE_TABLES) {
    for (const row of tableRows.get(table) ?? []) {
      if (!listed.has(row._id) || set.has(row._id) || traceWhy(table, row, tv) !== null) continue;
      set.add(table, row._id);
      grew = true;
    }
  }
  return grew;
}

/** After the fixpoint: a listed trace row that did not join refuses with the reason; every listed trace row is recorded as judged. */
export function traceRefusals(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, listed: ReadonlySet<string>, tv: TraceView, out: ManifestRefusal[], consumed: Set<string>): void {
  for (const table of TRACE_TABLES) {
    for (const row of tableRows.get(table) ?? []) {
      if (!listed.has(row._id)) continue;
      // A listed id that names a trace row was judged here (joined, or refused with its reason): it is not a stale approval.
      consumed.add(row._id);
      if (set.has(row._id)) continue;
      out.push({ code: "TRACE_ROW_NOT_PURGEABLE", table, detail: `an approved trace row is not proven to belong only to a purged deposit root: ${traceWhy(table, row, tv) ?? "it did not join the purge"}`, count: 1 });
    }
  }
}

/** A kept row that quotes the full number of a purged voucher (any case) would lose its reference: refuse. */
export function checkVoucherNumbers(set: PurgeSet, tableRows: ReadonlyMap<string, Row[]>, out: ManifestRefusal[]): void {
  const numbers = (tableRows.get("paymentVouchers") ?? []).filter((r) => set.has(r._id)).map((r) => text(r.voucherNumber).toLowerCase()).filter((n) => n !== "");
  if (numbers.length === 0) return;
  for (const [table, rows] of tableRows) {
    const hits = rows.filter((r) => {
      if (set.has(r._id)) return false;
      const body = JSON.stringify(r).toLowerCase();
      return numbers.some((n) => body.includes(n));
    });
    if (hits.length > 0) out.push({ code: "TRACE_ROW_NOT_PURGEABLE", table, detail: "a kept row quotes the number of a purged payment voucher", count: hits.length });
  }
}
