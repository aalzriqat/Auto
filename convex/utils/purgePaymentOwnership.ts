/**
 * SCRUM-1023 Phase 1d, review round 3 (B3): the OWNERSHIP ALLOW-LIST for purged money rows.
 *
 * INVARIANT: every purged `canonicalPayments` row and every purged legacy `transactions` row is OWNED, meaning a purged ROOT positively
 * claims it through a TYPED binding (an exact writer shape, never a row that merely contains an id) and the row passes the ownership checks.
 * A purged row that no root claims refuses whatever `approvedLiveRowIds` holds: approval only lifts LIVE_STATE_ROW, it never proves.
 * Typed bindings and their writers are listed in docs/architecture/scrum1023-purge-invariants.md (section 13, B3).
 */
import type { PurgeSet, Row, TokenIndex } from "./purgeSurvivors";
import { setOffPaymentKeyPrefix } from "./financeSetOffKeys";

type Tables = ReadonlyMap<string, Row[]>;

/** Tables whose rows carry money or ownership: a token that names one of these rows must name a row in the purge (descriptive kinds such as quotes, customers and vehicles may be named). */
export const MONEY_KINDS: ReadonlySet<string> = new Set([
  "deposits", "depositVehicleHolds", "depositApplications", "sales", "financeApplications", "expenses", "accountingEvents", "journalEntries", "canonicalPayments",
  "transactions", "collectionPayments", "depositRequests", "paymentVouchers", "receivables", "postDatedCheques", "bankStatementLines", "paymentIntents",
]);
const ROOT_KINDS: ReadonlySet<string> = new Set(["deposits", "depositVehicleHolds", "sales", "financeApplications", "expenses"]);

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** id -> table for every row this run read, restricted to the kinds that carry money or ownership. */
export function moneyKindOf(tableRows: Tables): Map<string, string> {
  const out = new Map<string, string>();
  for (const [table, rows] of tableRows) if (MONEY_KINDS.has(table)) for (const r of rows) out.set(r._id, table);
  return out;
}

export interface Ownership { byRoot: Map<string, Row[]>; refused: number }

const rootsOf = (set: PurgeSet, tableRows: Tables, table: string): Row[] => (tableRows.get(table) ?? []).filter((r) => set.rootIds.has(r._id));

/** Whether an event of the purge names only roots that leave: any root-class or hold id it carries must be in the purge. */
function eventNamesOnlyPurged(e: Row, set: PurgeSet, tok: TokenIndex, kindOf: ReadonlyMap<string, string>): boolean {
  return tok.of(e).every((t) => !ROOT_KINDS.has(kindOf.get(t) ?? "") || set.has(t));
}

/**
 * Claims every purged canonical payment for exactly one purged root (deposit, finance application or sale) and checks it: its event and links stay inside
 * the purge, every money row it names is in the purge (a hold must be the owner's), and its customer is the owner's. `refused` counts the payments that
 * no root claims, that two roots claim, or that fail a check; `byRoot` gives each deposit its claimed payments for the balance proof.
 */
export function ownPayments(set: PurgeSet, tableRows: Tables, tok: TokenIndex): Ownership {
  const deposits = rootsOf(set, tableRows, "deposits");
  const applications = rootsOf(set, tableRows, "financeApplications");
  const sales = rootsOf(set, tableRows, "sales");
  const events = new Map((tableRows.get("accountingEvents") ?? []).map((e) => [e._id, e]));
  const holdOwner = new Map((tableRows.get("depositVehicleHolds") ?? []).map((h) => [h._id, text(h.depositId)]));
  const kindOf = moneyKindOf(tableRows);
  const byRoot = new Map<string, Row[]>();
  let refused = 0;
  for (const p of tableRows.get("canonicalPayments") ?? []) {
    if (!set.has(p._id)) continue;
    const reference = text(p.externalReference);
    const event = events.get(text(p.accountingEventId));
    const owners = new Map<string, { customerId: unknown; strict: boolean }>();
    for (const d of deposits) {
      const payload = (event?.payload ?? {}) as Record<string, unknown>;
      const byEvent = event !== undefined && (event.sourceId === d._id || payload.depositId === d._id);
      const byHold = p.direction === "OUT" && reference.startsWith("Deposit slice refund ") && holdOwner.get(reference.slice("Deposit slice refund ".length)) === d._id;
      const byReference = reference === (p.direction === "IN" ? `Deposit ${d._id}` : `Deposit refund ${d._id}`);
      if (p._id === d.canonicalPaymentId || byReference || byHold || byEvent) owners.set(d._id, { customerId: d.customerId, strict: true });
    }
    for (const a of applications) {
      if (p.direction === "IN" && reference === `Finance disbursement for application ${a._id}`) owners.set(a._id, { customerId: a.customerId, strict: false });
      // SCRUM-1068: the non-cash payment a finance-company forward set-off allocates (versioned key, one per set-off).
      if (p.direction === "IN" && p.method === "FINANCE_SET_OFF" && typeof p.idempotencyKey === "string" && p.idempotencyKey.startsWith(setOffPaymentKeyPrefix(a._id))) owners.set(a._id, { customerId: a.customerId, strict: false });
    }
    for (const s of sales) {
      if (p.idempotencyKey === `trade_in_payment_${s._id}`) owners.set(s._id, { customerId: s.customerId, strict: false });
    }
    const owner = owners.size === 1 ? [...owners.entries()][0] : undefined;
    if (owner === undefined) { refused += 1; continue; }
    const [rootId, { customerId, strict }] = owner;
    byRoot.set(rootId, [...(byRoot.get(rootId) ?? []), p]);
    const linksIn = [p.accountingEventId, p.originalPaymentId, p.reversalPaymentId].every((id) => id === undefined || (typeof id === "string" && set.has(id)));
    const eventOk = event === undefined || eventNamesOnlyPurged(event, set, tok, kindOf);
    const namedOk = tok.of(p).every((t) => {
      const kind = kindOf.get(t);
      if (kind === undefined) return true;
      if (kind === "depositVehicleHolds") return holdOwner.get(t) === rootId && set.has(t);
      if (kind === "deposits") return t === rootId;
      return set.has(t);
    });
    const customerOk = strict ? p.customerId === customerId : p.customerId === undefined || p.customerId === customerId;
    if (!linksIn || !eventOk || !namedOk || !customerOk) refused += 1;
  }
  return { byRoot, refused };
}

/** Money rows (deposits, holds, sales, ...) that a purged legacy transaction names and that do NOT all belong to the purge or to its own deposit. */
export function transactionNamesForeign(t: Row, ownDeposit: string, set: PurgeSet, tok: TokenIndex, kindOf: ReadonlyMap<string, string>, holdOwner: ReadonlyMap<string, string>): boolean {
  return tok.of(t).some((id) => {
    const kind = kindOf.get(id);
    if (kind === undefined || id === t._id) return false;
    if (kind === "deposits") return id !== ownDeposit;
    if (kind === "depositVehicleHolds") return holdOwner.get(id) !== ownDeposit;
    return !set.has(id);
  });
}
