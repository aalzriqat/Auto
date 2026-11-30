import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { makeDepositFixture, DEPOSIT_MINOR, type DepositWorld } from "../test-utils/purgeDeposits1dFixture";
import { codes, dealEvents, preview, type Manifest } from "../test-utils/purgePreview";
import { traceWhy } from "./utils/purgeTraceRows";
import { checkLegacyPeriods } from "./utils/purgeLegacyProofs";
import { refuseProtected } from "./utils/purgeManifestReads";
import { ReadBudget } from "./utils/purgeBudget";
import type { ManifestRefusal } from "./utils/purgeSurvivors";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 1 (B1 protected ids on the final set, R1 deposit payments, trace binding and money, legacy proofs, period read), the continuation of purgeTestRecords.scrum1023.preview1d.test.ts (split at the 600-line limit). Original scope: trace rows, legacy proofs, protected ids: the trace rows of a purged deposit root leave only when
 * PROVEN to belong to nothing else, a listed id is an overlay and never a proof, legacy `transactions` and SETTLED canonical
 * payments are proven whether or not the owner approved them, and a kept deposit's report cannot shift. Every refusal test
 * changes ONE fact of an otherwise ok manifest. Read-only: the dry run never writes.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world, voucher, collection, txn, foreign } = makeDepositFixture(seedWorld);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

/** Both SETTLED canonical payments of the deposit are live money rows: the owner names them, the proofs still run. */
const livePayments = (d: DepositWorld): string[] => [d.inPaymentId, d.outPaymentId];
const run = (d: DepositWorld, trace: string[] = [], live: string[] = livePayments(d), protectedIds: string[] = []): Promise<Manifest> =>
  preview(d.w, { depositIds: [d.depositId] }, [], live, [], { approvedTraceIds: trace, protectedIds });
const has = (m: Manifest, id: string): boolean => Object.values(m.idsByTable).flat().includes(id);

describe("round 1 (review): protected ids are judged against the FINAL set, journal lines included", () => {
  test("B1: a protected id that is a purged JOURNAL LINE (never in tableRows) refuses PROTECTED_ROW_IN_PURGE", async () => {
    const d = await world("b1-line");
    const base = await run(d);
    expect(base.ok).toBe(true);
    const line = base.idsByTable.journalLines?.[0];
    expect(line).toBeDefined();
    const m = await run(d, [], livePayments(d), [line as string]);
    expect(m.refusals.some((r) => r.code === "PROTECTED_ROW_IN_PURGE")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("B1: a protected id that a purged JOURNAL LINE merely names (its journal id) refuses PROTECTED_ROW_IN_PURGE", async () => {
    const d = await world("b1-line-names");
    const line = await d.w.t.run(async (ctx) => (await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", d.receipt.journalId)).first())!);
    const keptAccount = line.accountId;
    // a line names its account: a protected account id is named by a purged line (the account row itself is kept)
    const m = await run(d, [], livePayments(d), [keptAccount]);
    expect(m.refusals.some((r) => r.code === "PROTECTED_ROW_IN_PURGE")).toBe(true);
  });

  test("B1: a protected id that matches no row read at all refuses PROTECTED_ID_UNMATCHED (fail closed)", async () => {
    const d = await world("b1-unmatched");
    const m = await run(d, [], livePayments(d), ["not-a-row-of-this-org"]);
    expect(m.refusals.some((r) => r.code === "PROTECTED_ID_UNMATCHED")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("B1 twin: a protected id that is a KEPT row that was read (a deal's application) is matched and does not refuse", async () => {
    const d = await world("b1-kept");
    const keptApp = d.w.targets[1].applicationId;
    const m = await run(d, [], livePayments(d), [keptApp]);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
  });
});

describe("round 1 (review): R1, the deposit payment carries no accountingEventId in production", () => {
  test("the writers' shape (no accountingEventId on either payment) is ok: the default fixture", async () => {
    const d = await world("r1-absent");
    const rows = await d.w.t.run(async (ctx) => [await ctx.db.get(d.inPaymentId), await ctx.db.get(d.outPaymentId)]);
    expect(rows.every((p) => p !== null && p.accountingEventId === undefined)).toBe(true);
    const m = await run(d);
    expect(m.refusals).toEqual([]);
  });

  test("an accountingEventId that IS present and names a purged event passes", async () => {
    const d = await world("r1-present-purged");
    await d.w.t.run((ctx) => ctx.db.patch(d.inPaymentId, { accountingEventId: d.receipt.eventId }));
    expect((await run(d)).refusals).toEqual([]);
  });

  test("an accountingEventId that is present and names a KEPT event refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("r1-present-kept");
    const kept = (await dealEvents(d.w, 1))[0]._id;
    await d.w.t.run((ctx) => ctx.db.patch(d.inPaymentId, { accountingEventId: kept }));
    expect(codes(await run(d))).toContain("DEPOSIT_TRACE_PROOF");
  });

  test("the ledger binding of a deposit's money is still proven without the payment link: a refund event with no POSTED journal in the purge refuses DEPOSIT_REFUND_PROOF", async () => {
    const d = await world("r1-ledger");
    await d.w.t.run((ctx) => ctx.db.patch(d.refund.eventId, { journalEntryId: undefined }));
    expect(codes(await run(d))).toContain("DEPOSIT_REFUND_PROOF");
  });
});

/** The detail lines of one refusal code (the reason a proof gave), joined. */
const detailsOf = (m: Manifest, code: string): string => m.refusals.filter((r) => r.code === code).map((r) => `${r.table}: ${r.detail}`).join(" | ");
const keptDeposit = (d: DepositWorld, extra: Record<string, unknown> = {}): Promise<Id<"deposits">> =>
  d.w.t.run((ctx) => ctx.db.insert("deposits", {
    orgId: d.w.orgId, customerId: d.customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1, ...extra,
  } as never));

describe("round 1 (review): trace binding and money, one fact per test (the reason is asserted, not just a refusal)", () => {
  test("the reference and the canonical payment name DIFFERENT purged deposits", async () => {
    const d = await world("tb-different");
    const other = await keptDeposit(d);
    const c = await collection(d, { reference: `Deposit ${other}` });
    const m = await preview(d.w, { depositIds: [d.depositId, other] }, [], livePayments(d), [], { approvedTraceIds: [c], protectedIds: [] });
    expect(detailsOf(m, "TRACE_ROW_NOT_PURGEABLE")).toContain("its reference and its canonical payment name different deposits");
    expect(has(m, c)).toBe(false);
  });

  test("the reference names a deposit that is NOT a purged root (it stays)", async () => {
    const d = await world("tb-reference-kept");
    const other = await keptDeposit(d);
    const c = await collection(d, { reference: `Deposit ${other}` });
    const m = await run(d, [c]);
    expect(detailsOf(m, "TRACE_ROW_NOT_PURGEABLE")).toContain("its reference names a deposit that is not a purged root");
    expect(has(m, c)).toBe(false);
  });

  test("the canonical payment is not in the purge", async () => {
    const d = await world("tb-payment-kept");
    const keptPayment = await d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
      orgId: d.w.orgId, direction: "IN", customerId: d.customerId, method: "CASH", amountMinor: DEPOSIT_MINOR, currency: "JOD", scale: 3, status: "SETTLED",
      idempotencyKey: "tb-kept-payment", createdBy: d.w.actorId, createdAt: 1,
    } as never));
    const c = await collection(d, { canonicalPaymentId: keptPayment });
    const m = await run(d, [c]);
    expect(detailsOf(m, "TRACE_ROW_NOT_PURGEABLE")).toContain("its canonical payment is missing or not in the purge");
    expect(has(m, c)).toBe(false);
  });

  test("the amount differs from the deposit's (a whole payment of another amount)", async () => {
    const d = await world("tb-amount");
    await d.w.t.run((ctx) => ctx.db.patch(d.inPaymentId, { amountMinor: 49_000 }));
    const c = await collection(d, { amount: 49 });
    const m = await run(d, [c]);
    expect(detailsOf(m, "TRACE_ROW_NOT_PURGEABLE")).toContain("its amount differs from the deposit's");
    expect(has(m, c)).toBe(false);
  });

  test("a SLICE refund larger than the deposit refuses; a smaller slice joins (its twin)", async () => {
    const big = await world("tb-slice-big");
    await big.w.t.run((ctx) => ctx.db.patch(big.outPaymentId, { amountMinor: 60_000 }));
    const cBig = await collection(big, { canonicalPaymentId: big.outPaymentId, direction: "OUT", method: "REFUND", amount: 60, reference: `Deposit slice refund ${big.depositId}` });
    const mBig = await run(big, [cBig]);
    expect(detailsOf(mBig, "TRACE_ROW_NOT_PURGEABLE")).toContain("its amount differs from the deposit's");
    expect(has(mBig, cBig)).toBe(false);
    const small = await world("tb-slice-small");
    await small.w.t.run((ctx) => ctx.db.patch(small.outPaymentId, { amountMinor: 20_000 }));
    const cSmall = await collection(small, { canonicalPaymentId: small.outPaymentId, direction: "OUT", method: "REFUND", amount: 20, reference: `Deposit slice refund ${small.depositId}` });
    expect(has(await run(small, [cSmall]), cSmall)).toBe(true);
  });

  test("the canonical payment's currency differs from the deposit's", async () => {
    const d = await world("tb-currency");
    await d.w.t.run((ctx) => ctx.db.patch(d.inPaymentId, { currency: "USD" }));
    const c = await collection(d);
    const m = await run(d, [c]);
    expect(detailsOf(m, "TRACE_ROW_NOT_PURGEABLE")).toContain("its canonical payment currency differs from the deposit's");
    expect(has(m, c)).toBe(false);
  });

  test("a deposit that joined the purge by CLOSURE (in the set, not a ROOT) is no binding target: the voucher is not bound", () => {
    const dep = { _id: "dep1", orgId: "org", amountMinor: 1000, currency: "JOD" };
    const row = { _id: "v1", orgId: "org", depositId: "dep1", amountMinor: 1000, currency: "JOD" };
    const view = (roots: string[]) => ({
      orgId: "org", set: { has: () => true, rootIds: new Set(roots) }, tableRows: new Map(), tok: { of: () => [] },
      deposits: new Map([["dep1", dep]]), canonical: new Map(), holds: new Map(), events: new Map(),
    }) as never;
    expect(traceWhy("paymentVouchers", row as never, view([]))).toBe("the row is not bound to a purged deposit root");
    expect(traceWhy("paymentVouchers", row as never, view(["dep1"]))).toBeNull();
  });

  test("a voucher number stored in lowercase and quoted in UPPERCASE by a kept row refuses (both sides are folded)", async () => {
    const d = await world("voucher-number-upper");
    const v = await voucher(d, { voucherNumber: "rv-2026-000123" });
    await d.w.t.run((ctx) => ctx.db.insert("tasks", { orgId: d.w.orgId, assignedTo: d.w.actorId, title: "t", description: "see receipt RV-2026-000123", dueDate: 1, status: "PENDING" }));
    const m = await run(d, [v]);
    expect(m.refusals.some((r) => r.code === "TRACE_ROW_NOT_PURGEABLE" && r.table === "tasks")).toBe(true);
  });
});

describe("round 1 (review): legacy proofs, one fact per test", () => {
  const approved = (d: DepositWorld, ids: string[]): string[] => [...livePayments(d), ...ids];
  const unbalanced = "do not each sum to the deposit amount";

  test.each([["IN sum alone is wrong", 40, 50], ["IN equals OUT but both differ from the deposit amount", 40, 40]] as const)("%s", async (label, inAmount, outAmount) => {
    const d = await world(`lp-${label.replace(/\W+/g, "-")}`);
    const a = await txn(d, "IN", inAmount, { isDeleted: false });
    const b = await txn(d, "OUT", outAmount, { isDeleted: false });
    const m = await run(d, [], approved(d, [a, b]));
    expect(detailsOf(m, "DEPOSIT_TRACE_PROOF")).toContain(unbalanced);
    expect(m.ok).toBe(false);
  });

  test("a legacy row in a LOCKED period refuses CLOSED_PERIOD (any status other than OPEN)", async () => {
    const d = await world("lp-locked");
    const a = await txn(d, "IN", 50, { isDeleted: true });
    await d.w.t.run((ctx) => ctx.db.patch(d.w.octPeriodId, { status: "LOCKED" }));
    await d.w.t.run(async (ctx) => { for (const j of [d.receipt.journalId, d.refund.journalId]) await ctx.db.patch(j, { periodId: d.w.novPeriodId }); });
    const m = await run(d, [], approved(d, [a]));
    expect(m.refusals.some((r) => r.code === "CLOSED_PERIOD" && r.table === "transactions")).toBe(true);
  });

  test("a purged legacy row whose saleId names a sale row that NO LONGER EXISTS reaches the 'names a sale that stays' refusal (L2 is not equivalent)", async () => {
    const d = await world("lp-gone-sale");
    const sale = await foreign(d, "saleId");
    const a = await txn(d, "IN", 50, { isDeleted: true, saleId: sale });
    await d.w.t.run((ctx) => ctx.db.delete(sale as Id<"sales">));
    const m = await run(d, [], approved(d, [a]));
    expect(detailsOf(m, "DEPOSIT_TRACE_PROOF")).toContain("names a sale or expense that stays");
  });

  test("a non-SETTLED canonical payment of the deposit refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("lp-not-settled");
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { status: "VOIDED" }));
    const m = await run(d, [], [d.inPaymentId]);
    expect(detailsOf(m, "DEPOSIT_TRACE_PROOF")).toContain("canonicalPayments");
  });

  test.each(["originalPaymentId", "reversalPaymentId"] as const)("a %s outside the purge refuses DEPOSIT_TRACE_PROOF", async (field) => {
    const d = await world(`lp-link-${field}`);
    const keptPayment = await d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
      orgId: d.w.orgId, direction: "IN", customerId: d.customerId, method: "CASH", amountMinor: 1, currency: "JOD", scale: 3, status: "SETTLED", idempotencyKey: `lp-kept-${field}`, createdBy: d.w.actorId, createdAt: 1,
    } as never));
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { [field]: keptPayment } as never));
    const m = await run(d, [], [...livePayments(d), keptPayment]);
    expect(m.refusals.some((r) => r.code === "DEPOSIT_TRACE_PROOF" && r.table === "canonicalPayments")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("the only IN payment is not the deposit's own canonicalPaymentId: refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("lp-in-not-own");
    await d.w.t.run((ctx) => ctx.db.patch(d.depositId, { canonicalPaymentId: d.outPaymentId }));
    const m = await run(d);
    expect(m.refusals.some((r) => r.code === "DEPOSIT_TRACE_PROOF" && r.table === "canonicalPayments")).toBe(true);
  });

  test("the DEPOSIT_FORFEITED event of a KEPT deposit whose receipt is not excluded from revenue refuses KEPT_DEPOSIT_REPORT_SHIFT", async () => {
    const d = await world("lp-forfeit");
    const kept = await keptDeposit(d, { status: "APPLIED" });
    await d.w.t.run((ctx) => ctx.db.insert("transactions", {
      orgId: d.w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: "kept receipt", depositId: kept,
    } as never));
    await d.w.t.run((ctx) => ctx.db.patch(d.refund.eventId, { eventType: "DEPOSIT_FORFEITED", payload: { depositId: d.depositId, forfeitedDepositId: kept } } as never));
    const m = await run(d);
    expect(m.refusals.some((r) => r.code === "KEPT_DEPOSIT_REPORT_SHIFT")).toBe(true);
  });
});


describe("round 1 (review): the accounting period read is complete or it refuses with the budget code", () => {
  /** A stub of the one query `checkLegacyPeriods` makes: two periods, the purged legacy row sits in the SECOND. */
  const stub = (periods: unknown[]) => ({ db: { query: () => ({ withIndex: () => ({ take: (n: number) => Promise.resolve(periods.slice(0, n)) }) }) } }) as never;
  const periods = [
    { _id: "p1", startDate: 0, endDate: 99, status: "OPEN" },
    { _id: "p2", startDate: 100, endDate: 199, status: "OPEN" },
  ];
  const tableRows = new Map([["transactions", [{ _id: "t1", date: 150 }]]]) as never;
  const set = { has: () => true } as never;

  test("a period read cut short by the document budget refuses OVER_BOUND, never PERIOD_UNKNOWN for a row it did not look for", async () => {
    const budget = new ReadBudget({ perTableCap: 50, totalDocs: 10, totalRanges: 10 });
    budget.docs = 9;
    const out: ManifestRefusal[] = [];
    await checkLegacyPeriods(stub(periods), "org" as never, budget, set, tableRows, out, 50);
    expect(out.map((r) => r.code)).toEqual(["OVER_BOUND"]);
  });

  test("twin: with room for every period the same row maps to its period and nothing refuses", async () => {
    const budget = new ReadBudget({ perTableCap: 50, totalDocs: 10, totalRanges: 10 });
    const out: ManifestRefusal[] = [];
    const listed = await checkLegacyPeriods(stub(periods), "org" as never, budget, set, tableRows, out, 50);
    expect(out).toEqual([]);
    expect(listed.map((p) => p.periodId)).toEqual(["p2"]);
  });
});

describe("round 1 (review): a protected id in the set that no table or line read shows is still refused", () => {
  /** A root that exists but whose table was not scanned completely is in the set and in no read row (refuseProtected sees only what was read). */
  const make = (inSet: boolean) => {
    const refusals: ManifestRefusal[] = [];
    const run = { orgId: "org", refusals, set: { has: (id: string) => inSet && id === "p1" } } as never;
    return { refusals, run };
  };
  const tok = { of: () => [] } as never;

  test("in the set, read nowhere: PROTECTED_ROW_IN_PURGE on the purge set", () => {
    const { refusals, run } = make(true);
    refuseProtected(run, new Map(), [], tok, new Set(["p1"]), []);
    expect(refusals.map((r) => [r.code, r.table])).toEqual([["PROTECTED_ROW_IN_PURGE", "purgeSet"]]);
  });

  test("twin: not in the set and read nowhere: PROTECTED_ID_UNMATCHED only", () => {
    const { refusals, run } = make(false);
    refuseProtected(run, new Map(), [], tok, new Set(["p1"]), []);
    expect(refusals.map((r) => r.code)).toEqual(["PROTECTED_ID_UNMATCHED"]);
  });
});