import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { makeDepositFixture, DEPOSIT_MINOR, type DepositWorld } from "../test-utils/purgeDeposits1dFixture";
import { codes, preview, type Manifest } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 2 (B2 and its generalisation): a canonical payment that names a purged deposit is COUNTED by the proof
 * and FAILS it when it is of another customer (a filter that dropped it let it join by closure, proven by nothing; approving its id then
 * cleared the only gate). A purged deposit-shaped payment that is claimed by no root's proof refuses. Slice refunds name the HOLD, not the
 * deposit. Also pins mutants that survived round 1 (a protected journal line, a protected organization id). Read-only.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world } = makeDepositFixture(seedWorld);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

const run = (d: DepositWorld, live: string[], protectedIds: string[] = []): Promise<Manifest> =>
  preview(d.w, { depositIds: [d.depositId] }, [], live, [], { approvedTraceIds: [], protectedIds });
const base = (d: DepositWorld): string[] => [d.inPaymentId, d.outPaymentId];
const tableCodes = (m: Manifest, table: string): string[] => m.refusals.filter((r) => r.table === table).map((r) => r.code);
const has = (m: Manifest, id: string): boolean => Object.values(m.idsByTable).flat().includes(id);

/** The customer of the second deal (another customer than the deposit's). */
const otherCustomer = async (d: DepositWorld): Promise<Id<"customers">> =>
  (await d.w.t.run((ctx) => ctx.db.get(d.w.targets[1].applicationId as Id<"financeApplications">)))!.customerId;

/** A canonical payment shaped like the writers' (no accountingEventId, `externalReference` names the deposit), with fields overridden by `over`. */
const payment = (d: DepositWorld, direction: "IN" | "OUT", key: string, over: Record<string, unknown> = {}): Promise<Id<"canonicalPayments">> =>
  d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
    orgId: d.w.orgId, direction, payerType: "CUSTOMER", customerId: d.customerId, method: "CASH", amountMinor: 1_000, currency: "JOD", scale: 3, status: "SETTLED",
    idempotencyKey: key, externalReference: direction === "IN" ? `Deposit ${d.depositId}` : `Deposit refund ${d.depositId}`, receivedAt: 1, createdBy: d.w.actorId, createdAt: 1, ...over,
  } as never));

/** The deposit's own OUT is lowered so a 1 000 minor extra OUT balances the amount: the ONLY refusal left can be the extra payment's customer. */
const balanceOut = (d: DepositWorld): Promise<unknown> => d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { amountMinor: DEPOSIT_MINOR - 1_000 }));

describe("B2: a purged payment that names the deposit is counted, and another customer FAILS the proof", () => {
  test("Q3 control: an extra OUT of the deposit's own customer unbalances the refund sum and refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("b2-q3");
    const extra = await payment(d, "OUT", "b2-q3-extra");
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(false);
  });

  test("Q1: an extra SETTLED OUT of ANOTHER customer that names the purged deposit refuses DEPOSIT_TRACE_PROOF even when its id is approved", async () => {
    const d = await world("b2-q1");
    const extra = await payment(d, "OUT", "b2-q1-extra", { customerId: await otherCustomer(d) });
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(false);
  });

  test("Q1 isolated: the refund sum balances (49 000 + 1 000), so the other customer is the ONLY reason to refuse", async () => {
    const d = await world("b2-q1-balanced");
    await balanceOut(d);
    const extra = await payment(d, "OUT", "b2-q1b-extra", { customerId: await otherCustomer(d) });
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toEqual(["DEPOSIT_TRACE_PROOF"]);
    expect(m.ok).toBe(false);
  });

  test("Q1 twin: the same balanced split with the deposit's OWN customer is proven and leaves with the deposit", async () => {
    const d = await world("b2-q1-twin");
    await balanceOut(d);
    const extra = await payment(d, "OUT", "b2-q1t-extra");
    const m = await run(d, [...base(d), extra]);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(has(m, extra)).toBe(true);
  });

  test("Q4: an extra IN of ANOTHER customer (`Deposit <id>`) refuses DEPOSIT_TRACE_PROOF: a second IN is what `ins.length === 1` exists to refuse", async () => {
    const d = await world("b2-q4");
    const extra = await payment(d, "IN", "b2-q4-extra", { customerId: await otherCustomer(d) });
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(false);
  });
});

describe("B2 generalisation: a purged deposit-shaped payment claimed by no root's proof refuses, approved or not", () => {
  const keptDeposit = (d: DepositWorld): Promise<Id<"deposits">> => d.w.t.run((ctx) => ctx.db.insert("deposits", {
    orgId: d.w.orgId, customerId: d.customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "APPLIED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
  }));

  test("a payment that joins by closure (it links the purged OUT) but names a KEPT deposit refuses DEPOSIT_TRACE_PROOF even when approved", async () => {
    const d = await world("gen-kept");
    const kept = await keptDeposit(d);
    const extra = await payment(d, "OUT", "gen-kept-extra", { originalPaymentId: d.outPaymentId, externalReference: `Deposit refund ${kept}` });
    const m = await run(d, [...base(d), extra]);
    expect(has(m, extra) || m.refusals.some((r) => r.code === "SHARED_WITH_LIVE")).toBe(true);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(false);
  });

  test("a deposit-shaped reference naming an id this run cannot resolve refuses DEPOSIT_TRACE_PROOF (fail closed)", async () => {
    const d = await world("gen-unknown");
    const extra = await payment(d, "OUT", "gen-unknown-extra", { originalPaymentId: d.outPaymentId, externalReference: "Deposit slice refund notarealholdid12345" });
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(false);
  });

  /** A payment with a plain reference (so the reference rule cannot be what refuses) that joins by closure through the purged OUT. */
  const plain = (d: DepositWorld, key: string, over: Record<string, unknown> = {}): Promise<Id<"canonicalPayments">> =>
    payment(d, "OUT", key, { originalPaymentId: d.outPaymentId, externalReference: "plain refund", ...over });

  test("a payment whose plain-reference row still NAMES a kept deposit (in another field) refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("gen-kept-named");
    const kept = await keptDeposit(d);
    const extra = await plain(d, `deposit_refund_${kept}`);
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
  });

  test("a payment that names only a HOLD of a KEPT deposit (in another field) refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("gen-kept-hold");
    const kept = await keptDeposit(d);
    const h = await d.w.t.run((ctx) => ctx.db.insert("depositVehicleHolds", { orgId: d.w.orgId, depositId: kept, vehicleId: d.vehicleId, active: false, createdAt: 1 } as never));
    const extra = await plain(d, `deposit_slice_refund_${h}`);
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
  });

  test("a payment that is the own canonicalPaymentId of a KEPT deposit (and names nothing) refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("gen-kept-own");
    const kept = await keptDeposit(d);
    const extra = await plain(d, "gen-kept-own-extra");
    await d.w.t.run((ctx) => ctx.db.patch(kept, { canonicalPaymentId: extra }));
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
  });

  test("a payment that names no deposit at all is claimed by no root and refuses (round 3 reverses the round-2 control: that claim was false)", async () => {
    const d = await world("gen-plain");
    const extra = await payment(d, "OUT", "gen-plain-extra", { originalPaymentId: d.outPaymentId, externalReference: "plain refund" });
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
  });
});

describe("follow-up 4: slice refunds name the HOLD (`Deposit slice refund <holdId>`), proven through the hold -> deposit link", () => {
  const hold = (d: DepositWorld, over: Record<string, unknown> = {}): Promise<Id<"depositVehicleHolds">> => d.w.t.run((ctx) => ctx.db.insert("depositVehicleHolds", {
    orgId: d.w.orgId, depositId: d.depositId, vehicleId: d.vehicleId, active: false, createdAt: 1, allocatedAmountMinor: 0, allocationStatus: "RESOLVED", resolutionTreatment: "REFUND_TO_CUSTOMER", ...over,
  } as never));

  test("an extra slice-refund OUT (names the hold only) next to the whole refund unbalances the sum and refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("slice-extra");
    const h = await hold(d);
    const extra = await payment(d, "OUT", `deposit_slice_refund_${h}`, { externalReference: `Deposit slice refund ${h}` });
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(false);
  });

  test("a slice-refund OUT of ANOTHER customer that names only the hold refuses even when the sum balances", async () => {
    const d = await world("slice-other");
    await balanceOut(d);
    const h = await hold(d);
    const extra = await payment(d, "OUT", `deposit_slice_refund_${h}`, { externalReference: `Deposit slice refund ${h}`, customerId: await otherCustomer(d) });
    const m = await run(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toEqual(["DEPOSIT_TRACE_PROOF"]);
  });

  test("the pure slice path (two slice refunds summing to the amount, no whole refund) is proven through the hold link and leaves", async () => {
    const d = await world("slice-pure");
    const [h1, h2] = [await hold(d), await hold(d)];
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { amountMinor: 30_000, idempotencyKey: `deposit_slice_refund_${h1}`, externalReference: `Deposit slice refund ${h1}` }));
    const second = await payment(d, "OUT", `deposit_slice_refund_${h2}`, { amountMinor: 20_000, externalReference: `Deposit slice refund ${h2}` });
    const m = await run(d, [...base(d), second]);
    expect(codes(m)).not.toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(true);
    expect(has(m, second)).toBe(true);
  });
});

describe("sibling audit: legacy transactions must not be dropped from the proof by a filter either", () => {
  test("a purged legacy transaction with NO depositId field whose text names the purged deposit refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("txn-no-depositid");
    await d.w.t.run((ctx) => ctx.db.insert("transactions", {
      orgId: d.w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: `Deposit ${d.depositId}`, isDeleted: true, idempotencyKey: "txn-no-depositid",
    } as never));
    const m = await run(d, base(d));
    expect(m.refusals.some((r) => r.code === "DEPOSIT_TRACE_PROOF" && r.table === "transactions")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("a purged legacy transaction of the deposit that also names a KEPT deposit refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("txn-two-deposits");
    const kept = await d.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: d.w.orgId, customerId: d.customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "APPLIED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
    }));
    await d.w.t.run((ctx) => ctx.db.insert("transactions", {
      orgId: d.w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: `Deposit ${kept}`, depositId: d.depositId, isDeleted: true, excludedFromRevenue: true, idempotencyKey: "txn-two-deposits",
    } as never));
    const m = await run(d, base(d));
    expect(m.refusals.some((r) => r.code === "DEPOSIT_TRACE_PROOF" && r.table === "transactions")).toBe(true);
    expect(m.ok).toBe(false);
  });
});

describe("surviving mutants of round 1: protected ids that the run read", () => {
  test("Q4: a protected id that is a purged JOURNAL LINE refuses PROTECTED_ROW_IN_PURGE and is NOT also reported unmatched", async () => {
    const d = await world("q4-line");
    const first = await run(d, base(d));
    const line = first.idsByTable.journalLines?.[0] as string;
    const m = await run(d, base(d), [line]);
    expect(codes(m)).toContain("PROTECTED_ROW_IN_PURGE");
    expect(codes(m)).not.toContain("PROTECTED_ID_UNMATCHED");
  });

  test("Q5: the organization id the run read is a known id (never PROTECTED_ID_UNMATCHED)", async () => {
    const d = await world("q5-org");
    const m = await run(d, base(d), [d.w.orgId]);
    // every purged row names its organization, so the id is protected AND matched: PROTECTED_ROW_IN_PURGE only (fail closed)
    expect(codes(m)).toContain("PROTECTED_ROW_IN_PURGE");
    expect(codes(m)).not.toContain("PROTECTED_ID_UNMATCHED");
  });
});
