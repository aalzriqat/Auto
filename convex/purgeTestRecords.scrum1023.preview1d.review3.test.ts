import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { makeDepositFixture, DEPOSIT_MINOR, type DepositWorld } from "../test-utils/purgeDeposits1dFixture";
import { cloneEntry, codes, dealEvents, preview, type Manifest } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 3 (B3, the ownership allow-list): every purged canonical payment and every purged legacy transaction
 * must be OWNED by a purged root through a typed binding; a row that no root claims refuses whatever is in `approvedLiveRowIds`.
 * B1, B2 and B3 were one class (a row joins by closure and reached ok:true on id approval alone), so these tests do not pin one shape:
 * they pin the rule from several sides. Read-only.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world } = makeDepositFixture(seedWorld);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

const run = (d: DepositWorld, live: string[], roots: { applicationIds?: string[] } = {}): Promise<Manifest> =>
  preview(d.w, { depositIds: [d.depositId], ...roots }, [], live, [], { approvedTraceIds: [], protectedIds: [] });
const base = (d: DepositWorld): string[] => [d.inPaymentId, d.outPaymentId];
const tableCodes = (m: Manifest, table: string): string[] => m.refusals.filter((r) => r.table === table).map((r) => r.code);

const otherCustomer = async (d: DepositWorld): Promise<Id<"customers">> =>
  (await d.w.t.run((ctx) => ctx.db.get(d.w.targets[1].applicationId as Id<"financeApplications">)))!.customerId;

/** A kept REFUNDED deposit of `customerId` and a kept ledger event that names it (the opening-refund shape: the payment binds by its event only). */
async function keptDepositWithEvent(d: DepositWorld, customerId: Id<"customers">, key: string): Promise<{ depositId: Id<"deposits">; eventId: Id<"accountingEvents"> }> {
  const depositId = await d.w.t.run((ctx) => ctx.db.insert("deposits", {
    orgId: d.w.orgId, customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
  }));
  const source = (await dealEvents(d.w, 1))[0];
  const { eventId } = await cloneEntry(d.w, source._id, `kept-ev-${key}`, true, { depositId, amountMinor: DEPOSIT_MINOR }, "DEPOSIT_REFUNDED");
  await d.w.t.run((ctx) => ctx.db.patch(eventId, { sourceId: depositId }));
  return { depositId, eventId };
}

/** A SETTLED OUT payment with a PLAIN reference (no deposit named in its text) that joins by closure through the purged OUT. */
const joined = (d: DepositWorld, key: string, over: Record<string, unknown> = {}): Promise<Id<"canonicalPayments">> =>
  d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
    orgId: d.w.orgId, direction: "OUT", payerType: "CUSTOMER", customerId: d.customerId, method: "CASH", amountMinor: 1_000, currency: "JOD", scale: 3, status: "SETTLED",
    idempotencyKey: key, externalReference: "plain refund", receivedAt: 1, createdBy: d.w.actorId, createdAt: 1, originalPaymentId: d.outPaymentId, ...over,
  } as never));

const refuses = (m: Manifest): void => {
  expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
  expect(m.ok).toBe(false);
};

describe("B3: a purged payment bound to a KEPT deposit by its event only is unowned, even when its id is approved", () => {
  test("E1: same customer, event names a kept REFUNDED deposit, joins through originalPaymentId", async () => {
    const d = await world("b3-e1");
    const kept = await keptDepositWithEvent(d, d.customerId, "e1");
    const extra = await joined(d, "b3-e1-extra", { accountingEventId: kept.eventId });
    refuses(await run(d, [...base(d), extra]));
  });

  test("E1c: the same, joined through reversalPaymentId", async () => {
    const d = await world("b3-e1c");
    const kept = await keptDepositWithEvent(d, d.customerId, "e1c");
    const extra = await joined(d, "b3-e1c-extra", { accountingEventId: kept.eventId, originalPaymentId: undefined, reversalPaymentId: d.outPaymentId });
    refuses(await run(d, [...base(d), extra]));
  });

  test("Seat 2 E1: another customer's kept REFUNDED deposit, joined through originalPaymentId", async () => {
    const d = await world("b3-s2e1-orig");
    const other = await otherCustomer(d);
    const kept = await keptDepositWithEvent(d, other, "s2e1o");
    const extra = await joined(d, "b3-s2e1o-extra", { accountingEventId: kept.eventId, customerId: other });
    refuses(await run(d, [...base(d), extra]));
  });

  test("Seat 2 E1: another customer's kept REFUNDED deposit, joined through reversalPaymentId", async () => {
    const d = await world("b3-s2e1-rev");
    const other = await otherCustomer(d);
    const kept = await keptDepositWithEvent(d, other, "s2e1r");
    const extra = await joined(d, "b3-s2e1r-extra", { accountingEventId: kept.eventId, customerId: other, originalPaymentId: undefined, reversalPaymentId: d.outPaymentId });
    refuses(await run(d, [...base(d), extra]));
  });
});

describe("B3: a purged payment that no root claims refuses, approved or not", () => {
  test("E2 (Seat 2): another customer's SETTLED payment naming no deposit at all, joined through originalPaymentId", async () => {
    const d = await world("b3-e2");
    const extra = await joined(d, "b3-e2-extra", { customerId: await otherCustomer(d) });
    refuses(await run(d, [...base(d), extra]));
  });

  test("E2 same customer: the allow-list does not depend on the customer; a payment with no binding is unowned", async () => {
    const d = await world("b3-e2-same");
    const extra = await joined(d, "b3-e2s-extra");
    refuses(await run(d, [...base(d), extra]));
  });

  test("an operator-typed reference (`Deposit payment`) is not a binding: the payment is unowned and refuses", async () => {
    const d = await world("b3-typed");
    const extra = await joined(d, "b3-typed-extra", { externalReference: "Deposit payment" });
    refuses(await run(d, [...base(d), extra]));
  });

  test("a payment whose event stays (present accountingEventId outside the purge) refuses even when a root claims it by reference", async () => {
    const d = await world("b3-event-stays");
    const kept = await keptDepositWithEvent(d, d.customerId, "stays");
    const extra = await joined(d, "b3-stays-extra", { accountingEventId: kept.eventId, externalReference: `Deposit refund ${d.depositId}`, amountMinor: 1 });
    refuses(await run(d, [...base(d), extra]));
  });
});

describe("B3: a finance disbursement payment is owned by its purged APPLICATION root (financeReceipt.ts:363)", () => {
  const disbursement = (d: DepositWorld, key: string, over: Record<string, unknown> = {}): Promise<Id<"canonicalPayments">> => d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
    orgId: d.w.orgId, direction: "IN", payerType: "MANUAL_FINANCE_COMPANY", method: "BANK_TRANSFER", amountMinor: 1_000, currency: "JOD", scale: 3, status: "VOIDED",
    idempotencyKey: key, externalReference: `Finance disbursement for application ${d.w.targets[0].applicationId}`, receivedAt: 1, createdBy: d.w.actorId, createdAt: 1, ...over,
  } as never));
  const withApp = (d: DepositWorld, live: string[]): Promise<Manifest> => run(d, live, { applicationIds: [d.w.targets[0].applicationId] });

  test("control: the customer-less disbursement of the purged application is owned (no DEPOSIT_TRACE_PROOF on canonicalPayments)", async () => {
    const d = await world("b3-app-ok");
    const extra = await disbursement(d, "b3-app-ok-extra");
    const m = await withApp(d, [...base(d), extra]);
    expect(m.idsByTable.canonicalPayments).toContain(extra);
    expect(tableCodes(m, "canonicalPayments")).not.toContain("DEPOSIT_TRACE_PROOF");
  });

  test("the same payment carrying ANOTHER customer is not the application's and refuses", async () => {
    const d = await world("b3-app-other");
    const extra = await disbursement(d, "b3-app-other-extra", { customerId: await otherCustomer(d) });
    const m = await withApp(d, [...base(d), extra]);
    expect(tableCodes(m, "canonicalPayments")).toContain("DEPOSIT_TRACE_PROOF");
  });

  test("a disbursement whose reference names an application that is NOT purged has no owner and refuses", async () => {
    const d = await world("b3-app-kept");
    const extra = await disbursement(d, "b3-app-kept-extra", { externalReference: `Finance disbursement for application ${d.w.targets[1].applicationId}`, originalPaymentId: d.outPaymentId });
    const m = await withApp(d, [...base(d), extra]);
    // closure already keeps a row that names a kept application out of the set (SHARED_WITH_LIVE); if it ever joined, ownership must refuse it
    expect((m.idsByTable.canonicalPayments ?? []).includes(extra) ? tableCodes(m, "canonicalPayments").includes("DEPOSIT_TRACE_PROOF") : codes(m).includes("SHARED_WITH_LIVE")).toBe(true);
    expect(m.ok).toBe(false);
  });
});

describe("B3: legacy transactions are owned the same way (hold resolution)", () => {
  const keptHold = async (d: DepositWorld): Promise<Id<"depositVehicleHolds">> => {
    const kept = await keptDepositWithEvent(d, d.customerId, "hold");
    return await d.w.t.run((ctx) => ctx.db.insert("depositVehicleHolds", { orgId: d.w.orgId, depositId: kept.depositId, vehicleId: d.vehicleId, active: false, createdAt: 1 } as never));
  };

  test("T1: a transaction of the purged deposit whose text names a HOLD of a KEPT deposit refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("b3-t1");
    const h = await keptHold(d);
    await d.w.t.run((ctx) => ctx.db.insert("transactions", {
      orgId: d.w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: `slice ${h}`, depositId: d.depositId, isDeleted: true, excludedFromRevenue: true, idempotencyKey: "b3-t1",
    } as never));
    const m = await run(d, base(d));
    expect(m.refusals.some((r) => r.code === "DEPOSIT_TRACE_PROOF" && r.table === "transactions")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("T2: a LIVE transaction with no depositId whose text names a hold of the PURGED deposit is unowned and refuses, approved", async () => {
    const d = await world("b3-t2");
    const h = await d.w.t.run((ctx) => ctx.db.insert("depositVehicleHolds", {
      orgId: d.w.orgId, depositId: d.depositId, vehicleId: d.vehicleId, active: false, createdAt: 1, allocatedAmountMinor: 0, allocationStatus: "RESOLVED", resolutionTreatment: "REFUND_TO_CUSTOMER",
    } as never));
    const t = await d.w.t.run((ctx) => ctx.db.insert("transactions", {
      orgId: d.w.orgId, type: "OUT", amount: 50, date: OCT_20, category: "DEPOSIT", description: `slice refund ${h}`, idempotencyKey: "b3-t2",
    } as never));
    const m = await run(d, [...base(d), t]);
    expect(m.refusals.some((r) => r.code === "DEPOSIT_TRACE_PROOF" && r.table === "transactions")).toBe(true);
    expect(m.ok).toBe(false);
  });
});

describe("controls: the ruled shapes still reach ok:true", () => {
  test("the production-shaped deposit (reference-bound IN and OUT) is owned and leaves", async () => {
    const d = await world("b3-ctl-base");
    const m = await run(d, base(d));
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
  });

  test("the event-only binding (opening-refund shape) of the PURGED deposit is owned: an OUT with a plain reference and the purged refund event", async () => {
    const d = await world("b3-ctl-event");
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { externalReference: "plain refund", accountingEventId: d.refund.eventId }));
    await d.w.t.run((ctx) => ctx.db.patch(d.refund.eventId, { sourceId: d.depositId }));
    const m = await run(d, base(d));
    expect(codes(m)).not.toContain("DEPOSIT_TRACE_PROOF");
    expect(m.ok).toBe(true);
  });
});
