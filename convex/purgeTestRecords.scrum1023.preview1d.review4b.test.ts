import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { makeDepositFixture, DEPOSIT_MINOR, type DepositWorld } from "../test-utils/purgeDeposits1dFixture";
import { preview, type Manifest } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";
import { MONEY_KINDS, ownPayments } from "./utils/purgePaymentOwnership";
import { PURGE_ORG_INDEX, PURGE_PARENT_INDEX, PURGE_ROOT_SURVIVOR_INDEX, PURGE_SCANNED_BY_GET } from "./utils/purgeImpactMap";
import { PurgeSet, TokenIndex, type Row } from "./utils/purgeSurvivors";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 4: the pinning tests both seats asked for, each aimed at a clause of the ownership
 * allow-list that a mutant could drop without any earlier test noticing. Read-only.
 *  (a) accountingEventId is a link that must stay inside the purge, even when the event row was never read;
 *  (b) a transaction with a KEPT depositId and a purged saleId (category DEPOSIT, soft deleted) is not owned by the sale;
 *  (c) a binding is an exact shape: a reference that merely CONTAINS an id is not one;
 *  (d) an event that names a second, KEPT deposit does not own a payment;
 *  (e) every entry of MONEY_KINDS is a table the run reads and a kind that must stay inside the purge.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world } = makeDepositFixture(seedWorld);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

const D = "depositroot00001";
const KEPT_DEPOSIT = "keptdeposit00001";
const P = "payment000000001";
const CUSTOMER = "customer00000001";

const payment = (over: Record<string, unknown> = {}): Row => ({ _id: P, direction: "IN", customerId: CUSTOMER, externalReference: "plain", ...over });
const deposit = (id = D): Row => ({ _id: id, customerId: CUSTOMER, canonicalPaymentId: id === D ? P : "other-payment-id" });

/** Refused count of ownPayments for one purged payment owned by the purged deposit root D (its canonicalPaymentId). */
function refusedBy(p: Row, extraRows: Array<[string, Row[]]> = [], inSet: Array<[string, string]> = [], opts: { roots?: Array<[string, Row]> } = {}): number {
  const set = new PurgeSet();
  set.addRoot("deposits", D);
  set.add("canonicalPayments", p._id);
  for (const [table, id] of inSet) set.add(table, id);
  for (const [table, row] of opts.roots ?? []) set.addRoot(table, row._id);
  const rows = new Map<string, Row[]>([["deposits", [deposit()]], ["canonicalPayments", [p]], ...extraRows]);
  return ownPayments(set, rows, new TokenIndex()).refused;
}

describe("(a) accountingEventId stays inside the purge, read or not", () => {
  test("a payment whose accountingEventId names an event that was never read (deleted) refuses", () => {
    expect(refusedBy(payment({ accountingEventId: "goneevent0000001" }))).toBe(1);
    expect(refusedBy(payment())).toBe(0);
  });

  test("a payment whose accountingEventId names a READ event that is in the purge and names only the purged deposit is owned", () => {
    const event: Row = { _id: "event00000000001", sourceId: D, payload: { depositId: D } };
    expect(refusedBy(payment({ accountingEventId: event._id }), [["accountingEvents", [event]]], [["accountingEvents", event._id]])).toBe(0);
  });
});

describe("(a2) originalPaymentId and reversalPaymentId stay inside the purge, read or not", () => {
  test.each(["originalPaymentId", "reversalPaymentId"] as const)("a payment whose %s names a payment that was never read refuses", (field) => {
    expect(refusedBy(payment({ [field]: "gonepayment00001" }))).toBe(1);
  });
});

describe("(b) a transaction naming a KEPT deposit is not owned through its purged sale", () => {
  const txn = (d: DepositWorld, over: Record<string, unknown>): Promise<Id<"transactions">> => d.w.t.run((ctx) => ctx.db.insert("transactions", {
    orgId: d.w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: "legacy", isDeleted: true, idempotencyKey: "r4-b", ...over,
  } as never));
  const sale = (d: DepositWorld): Promise<Id<"sales">> => d.w.t.run((ctx) => ctx.db.insert("sales", {
    orgId: d.w.orgId, vehicleId: d.vehicleId, customerId: d.customerId, salespersonId: d.w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true,
  } as never));
  const keptDeposit = (d: DepositWorld): Promise<Id<"deposits">> => d.w.t.run((ctx) => ctx.db.insert("deposits", {
    orgId: d.w.orgId, customerId: d.customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
  } as never));
  const refused = (m: Manifest): boolean => m.refusals.some((r) => r.table === "transactions" && r.code === "DEPOSIT_TRACE_PROOF");

  test("category DEPOSIT, soft deleted, depositId of a KEPT deposit, saleId of a purged sale: refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("r4-b");
    const s = await sale(d);
    const kept = await keptDeposit(d);
    const t = await txn(d, { saleId: s, depositId: kept, customerId: d.customerId });
    const m = await preview(d.w, { saleIds: [s] }, [], [], [], { approvedTraceIds: [], protectedIds: [] });
    expect((m.idsByTable.transactions ?? []).includes(t)).toBe(true);
    expect(refused(m)).toBe(true);
  });

  test("control: the same row bound to the purged sale only (no depositId) is owned", async () => {
    const d = await world("r4-b-ctl");
    const s = await sale(d);
    await txn(d, { saleId: s, customerId: d.customerId });
    const m = await preview(d.w, { saleIds: [s] }, [], [], [], { approvedTraceIds: [], protectedIds: [] });
    expect(refused(m)).toBe(false);
  });
});

describe("(c) a binding is an exact shape; a reference that merely contains an id binds nothing", () => {
  test.each([
    ["the deposit id followed by more text", { externalReference: `Deposit ${D} extra` }],
    ["text before the deposit reference", { externalReference: `x Deposit ${D}` }],
    ["an OUT payment with the IN reference", { direction: "OUT", externalReference: `Deposit ${D}` }],
    ["an IN payment with the OUT reference", { direction: "IN", externalReference: `Deposit refund ${D}` }],
    ["the deposit id alone", { externalReference: D }],
  ])("deposit root: %s", (_label, over) => {
    const set = new PurgeSet();
    set.addRoot("deposits", D);
    set.add("canonicalPayments", P);
    const unbound = { ...deposit(), canonicalPaymentId: "someotherpayment" };
    expect(ownPayments(set, new Map([["deposits", [unbound]], ["canonicalPayments", [payment(over)]]]), new TokenIndex()).refused).toBe(1);
  });

  test("deposit root: the exact IN and OUT references DO bind (controls)", () => {
    for (const over of [{ direction: "IN", externalReference: `Deposit ${D}` }, { direction: "OUT", externalReference: `Deposit refund ${D}` }]) {
      const set = new PurgeSet();
      set.addRoot("deposits", D);
      set.add("canonicalPayments", P);
      const unbound = { ...deposit(), canonicalPaymentId: "someotherpayment" };
      expect(ownPayments(set, new Map([["deposits", [unbound]], ["canonicalPayments", [payment(over)]]]), new TokenIndex()).refused).toBe(0);
    }
  });

  test("application root: only the exact `Finance disbursement for application <id>` IN reference binds", () => {
    const A = "application00001";
    const run = (over: Record<string, unknown>): number => {
      const set = new PurgeSet();
      set.addRoot("financeApplications", A);
      set.add("canonicalPayments", P);
      const rows = new Map<string, Row[]>([["financeApplications", [{ _id: A }]], ["canonicalPayments", [payment({ customerId: undefined, ...over })]]]);
      return ownPayments(set, rows, new TokenIndex()).refused;
    };
    expect(run({ externalReference: `Finance disbursement for application ${A}` })).toBe(0);
    expect(run({ externalReference: `Finance disbursement for application ${A} late` })).toBe(1);
    expect(run({ externalReference: `Finance disbursement for application ${A}`, direction: "OUT" })).toBe(1);
  });

  test("sale root: only the exact key `trade_in_payment_<id>` binds", () => {
    const S = "saleroot00000001";
    const run = (key: string): number => {
      const set = new PurgeSet();
      set.addRoot("sales", S);
      set.add("canonicalPayments", P);
      const rows = new Map<string, Row[]>([["sales", [{ _id: S, customerId: CUSTOMER }]], ["canonicalPayments", [payment({ idempotencyKey: key })]]]);
      return ownPayments(set, rows, new TokenIndex()).refused;
    };
    expect(run(`trade_in_payment_${S}`)).toBe(0);
    expect(run(`xtrade_in_payment_${S}`)).toBe(1);
    expect(run(`trade_in_payment_${S}_2`)).toBe(1);
  });

  test("slice refund: `Deposit slice refund <holdId>` binds only when that hold belongs to the deposit", () => {
    const run = (hold: Row, ref: string): number => {
      const set = new PurgeSet();
      set.addRoot("deposits", D);
      set.add("canonicalPayments", P);
      set.add("depositVehicleHolds", hold._id);
      const unbound = { ...deposit(), canonicalPaymentId: "someotherpayment" };
      const rows = new Map<string, Row[]>([["deposits", [unbound]], ["depositVehicleHolds", [hold]], ["canonicalPayments", [payment({ direction: "OUT", externalReference: ref })]]]);
      return ownPayments(set, rows, new TokenIndex()).refused;
    };
    expect(run({ _id: "hold000000000001", depositId: D }, "Deposit slice refund hold000000000001")).toBe(0);
    expect(run({ _id: "hold000000000001", depositId: D }, "Deposit slice refund hold000000000001 more")).toBe(1);
    expect(run({ _id: "hold000000000001", depositId: KEPT_DEPOSIT }, "Deposit slice refund hold000000000001")).toBe(1);
    // Exactly 21 characters before the hold id, containing "refund" but not the writer's prefix: still unbound.
    expect(run({ _id: "hold000000000001", depositId: D }, "Dep slice refund of: hold000000000001")).toBe(1);
  });

  test("slice refund of the SECOND deposit's hold is owned by that deposit alone, not by every deposit in the purge", () => {
    const D2 = "depositroot00002";
    const hold: Row = { _id: "hold000000000002", depositId: D2 };
    const set = new PurgeSet();
    set.addRoot("deposits", D);
    set.addRoot("deposits", D2);
    set.add("canonicalPayments", P);
    set.add("depositVehicleHolds", hold._id);
    const rows = new Map<string, Row[]>([
      ["deposits", [{ ...deposit(), canonicalPaymentId: "someotherpayment" }, { ...deposit(D2), canonicalPaymentId: "someotherpayment2" }]],
      ["depositVehicleHolds", [hold]],
      ["canonicalPayments", [payment({ direction: "OUT", externalReference: `Deposit slice refund ${hold._id}` })]],
    ]);
    const out = ownPayments(set, rows, new TokenIndex());
    expect(out.refused).toBe(0);
    expect([...out.byRoot.keys()]).toEqual([D2]);
  });
});

describe("(d) an event that names a KEPT deposit owns nothing", () => {
  const event = (extra: Record<string, unknown> = {}): Row => ({ _id: "event00000000001", sourceId: D, payload: { depositId: D, ...extra } });
  const run = (e: Row): number => refusedBy(
    payment({ externalReference: "plain", accountingEventId: e._id, canonicalPaymentId: undefined }),
    [["accountingEvents", [e]], ["deposits", [deposit(), deposit(KEPT_DEPOSIT)]]], [["accountingEvents", e._id]],
  );

  test("the event names the purged deposit only: owned (control)", () => { expect(run(event())).toBe(0); });
  test("the event also names a KEPT deposit in its payload: refuses", () => { expect(run(event({ otherDepositId: KEPT_DEPOSIT }))).toBe(1); });

  test.each(["sales", "financeApplications", "expenses"])("the event also names a %s row: refuses while it stays, owned once it is in the purge", (kind) => {
    const named: Row = { _id: "rootnamed0000001" };
    const withNamed = (inSet: Array<[string, string]>): number => refusedBy(
      payment({ externalReference: "plain", accountingEventId: "event00000000001", canonicalPaymentId: undefined }),
      [["accountingEvents", [event({ named: named._id })]], [kind, [named]]], [["accountingEvents", "event00000000001"], ...inSet],
    );
    expect(withNamed([])).toBe(1);
    expect(withNamed([[kind, named._id]])).toBe(0);
  });
});

describe("(e) every MONEY_KINDS entry is a table the run reads and a kind that must stay inside the purge", () => {
  const scanned = new Set([...Object.keys(PURGE_ORG_INDEX), ...Object.keys(PURGE_PARENT_INDEX), ...Object.keys(PURGE_ROOT_SURVIVOR_INDEX), ...PURGE_SCANNED_BY_GET]);

  test("each entry is read by the manifest (a dead entry is a removed entry)", () => {
    expect([...MONEY_KINDS].filter((k) => !scanned.has(k)).sort()).toEqual([]);
    expect(MONEY_KINDS.has("cashierReconciliations")).toBe(false);
  });

  // A LITERAL list, so dropping an entry from MONEY_KINDS removes a kind from the rule but not its test.
  const ALL_KINDS = [
    "accountingEvents", "bankStatementLines", "canonicalPayments", "collectionPayments", "depositApplications", "depositRequests", "depositVehicleHolds", "deposits",
    "expenses", "financeApplications", "journalEntries", "paymentIntents", "paymentVouchers", "postDatedCheques", "receivables", "sales", "transactions",
  ];
  test("MONEY_KINDS is exactly the pinned list", () => { expect([...MONEY_KINDS].sort()).toEqual(ALL_KINDS); });

  const KINDS = ALL_KINDS.filter((k) => k !== "deposits" && k !== "depositVehicleHolds");
  test.each(KINDS)("%s: a purged owned payment naming a KEPT row of this kind refuses; the same row in the purge does not", (kind) => {
    const kept: Row = { _id: "kind000000000001" };
    const named = payment({ note: kept._id });
    const rows: Array<[string, Row[]]> = [[kind, kind === "canonicalPayments" ? [named, kept] : [kept]]];
    expect(refusedBy(named, rows)).toBe(1);
    // A second purged PAYMENT is judged on its own: it is owned by no root here, so it refuses as the one unowned payment (not as the one that names it).
    expect(refusedBy(named, rows, [[kind, kept._id]])).toBe(kind === "canonicalPayments" ? 1 : 0);
  });

  test("deposits: naming ANOTHER deposit refuses, in the purge or not; naming its own does not", () => {
    const other = deposit(KEPT_DEPOSIT);
    expect(refusedBy(payment({ note: KEPT_DEPOSIT }), [["deposits", [deposit(), other]]])).toBe(1);
    expect(refusedBy(payment({ note: KEPT_DEPOSIT }), [["deposits", [deposit(), other]]], [["deposits", KEPT_DEPOSIT]])).toBe(1);
    expect(refusedBy(payment({ note: D }))).toBe(0);
  });

  test("depositVehicleHolds: naming a hold of its own deposit that is in the purge is fine; one that stays, or a foreign one, refuses", () => {
    const own: Row = { _id: "hold000000000001", depositId: D };
    const foreign: Row = { _id: "hold000000000002", depositId: KEPT_DEPOSIT };
    expect(refusedBy(payment({ note: own._id }), [["depositVehicleHolds", [own]]], [["depositVehicleHolds", own._id]])).toBe(0);
    expect(refusedBy(payment({ note: own._id }), [["depositVehicleHolds", [own]]])).toBe(1);
    expect(refusedBy(payment({ note: foreign._id }), [["depositVehicleHolds", [foreign]]], [["depositVehicleHolds", foreign._id]])).toBe(1);
  });
});
