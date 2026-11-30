import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { makeDepositFixture, DEPOSIT_MINOR, type DepositWorld } from "../test-utils/purgeDeposits1dFixture";
import { codes, dealEvents, preview, type Manifest } from "../test-utils/purgePreview";
import { traceWhy } from "./utils/purgeTraceRows";
import { checkLegacyPeriods } from "./utils/purgeLegacyProofs";
import { ReadBudget } from "./utils/purgeBudget";
import type { ManifestRefusal } from "./utils/purgeSurvivors";
import type { Id } from "./_generated/dataModel";

/**
 * SCRUM-1023 Phase 1d (trace rows, legacy proofs, protected ids): the trace rows of a purged deposit root leave only when
 * PROVEN to belong to nothing else, a listed id is an overlay and never a proof, legacy `transactions` and SETTLED canonical
 * payments are proven whether or not the owner approved them, and a kept deposit's report cannot shift. Every refusal test
 * changes ONE fact of an otherwise ok manifest. Read-only: the dry run never writes.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world, voucher, request, collection, txn, foreign } = makeDepositFixture(seedWorld);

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

describe("the baseline: a refunded deposit root with its ledger and payments", () => {
  test("control: no trace row, both payments named by the owner: ok, nothing else leaves", async () => {
    const d = await world("base");
    const m = await run(d);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.idsByTable.deposits).toEqual([d.depositId]);
    expect(has(m, d.inPaymentId) && has(m, d.outPaymentId)).toBe(true);
  });

  test("a SETTLED payment the owner did not name refuses LIVE_STATE_ROW (the approval is only about the live state)", async () => {
    const d = await world("base-unnamed");
    expect(codes(await run(d, [], [d.inPaymentId]))).toEqual(["LIVE_STATE_ROW"]);
  });
});

describe("trace rows - a listed id is an overlay, the proof decides", () => {
  test.each(["voucher", "request", "collection"] as const)("an UNLISTED %s row stays a SURVIVING_REFERENCE (an empty list refuses exactly as before)", async (kind) => {
    const d = await world(`unlisted-${kind}`);
    if (kind === "voucher") await voucher(d);
    else if (kind === "request") await request(d);
    else await collection(d);
    const m = await run(d);
    expect(codes(m)).toEqual(["SURVIVING_REFERENCE"]);
    expect(m.ok).toBe(false);
  });

  test("a listed and PROVEN voucher, confirmed request and collection payment join the purge", async () => {
    const d = await world("listed-ok");
    const [v, r, c] = [await voucher(d), await request(d), await collection(d)];
    const m = await run(d, [v, r, c]);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.idsByTable.paymentVouchers).toEqual([v]);
    expect(m.idsByTable.depositRequests).toEqual([r]);
    expect(m.idsByTable.collectionPayments).toEqual([c]);
  });

  test("the collection payment is also proven by its reference text when it names the deposit through a refund reference", async () => {
    const d = await world("listed-refund-ref");
    const c = await collection(d, { canonicalPaymentId: d.outPaymentId, direction: "OUT", method: "REFUND", reference: `Deposit refund ${d.depositId}` });
    const m = await run(d, [c]);
    expect(m.refusals).toEqual([]);
    expect(m.idsByTable.collectionPayments).toEqual([c]);
  });

  test("a listed trace row of a KEPT deposit refuses TRACE_ROW_NOT_PURGEABLE and does not join", async () => {
    const d = await world("kept-deposit");
    const keptDeposit = await d.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: d.w.orgId, customerId: d.customerId, vehicleId: d.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD",
      status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
    }));
    const v = await voucher(d, { depositId: keptDeposit, voucherNumber: "RV-OTHER-1" });
    const m = await run(d, [v]);
    expect(codes(m)).toEqual(["TRACE_ROW_NOT_PURGEABLE"]);
    expect(has(m, v)).toBe(false);
  });

  test.each([
    ["voucher amount differs", "voucher", { amountMinor: DEPOSIT_MINOR + 1 }],
    ["voucher currency differs", "voucher", { currency: "USD" }],
    ["request is still PENDING", "request", { status: "PENDING" }],
    ["request amount differs", "request", { amountMinor: 1 }],
    ["request names a different customer", "request", { customerIdOther: true }],
    ["collection is not POSTED", "collection", { status: "VOIDED" }],
    ["collection amount differs from its canonical payment", "collection", { amount: 49 }],
    ["collection reference is not a deposit trace", "collection", { reference: "INV-77" }],
    ["collection reference names another deposit", "collection", { referenceOtherDeposit: true }],
    ["collection names a receivable", "collection", { foreign: "receivableId" }],
    ["collection names a reconciliation", "collection", { foreign: "reconciliationId" }],
    ["collection names a sale", "collection", { foreign: "saleId" }],
    ["collection names a cheque", "collection", { foreign: "chequeId" }],
    
    ["collection names a bank account", "collection", { foreign: "bankAccountId" }],
  ] as const)("a listed row refuses TRACE_ROW_NOT_PURGEABLE when %s", async (_label, kind, change) => {
    const d = await world(`unproven-${_label.replace(/\W+/g, "-")}`);
    const extra: Record<string, unknown> = { ...change };
    if (typeof extra.foreign === "string") {
      const field = extra.foreign as "receivableId" | "reconciliationId" | "saleId" | "chequeId" | "bankAccountId";
      delete extra.foreign;
      extra[field] = await foreign(d, field);
    }
    if (extra.customerIdOther) {
      delete extra.customerIdOther;
      extra.customerId = await d.w.t.run(async (ctx) => (await ctx.db.get(d.w.targets[1].applicationId as Id<"financeApplications">))!.customerId);
    }
    if (extra.referenceOtherDeposit) {
      delete extra.referenceOtherDeposit;
      extra.reference = `Deposit ${await d.w.t.run((ctx) => ctx.db.insert("deposits", {
        orgId: d.w.orgId, customerId: d.customerId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
      }))}`;
    }
    const id = kind === "voucher" ? await voucher(d, extra) : kind === "request" ? await request(d, extra) : await collection(d, extra);
    const m = await run(d, [id]);
    expect(m.refusals.some((r) => r.code === "TRACE_ROW_NOT_PURGEABLE")).toBe(true);
    expect(has(m, id)).toBe(false);
    expect(m.ok).toBe(false);
  });

  test("a collection payment whose canonical payment carries a cashier session is not proven", async () => {
    const d = await world("cashier-session");
    const session = (await foreign(d, "reconciliationId")) as Id<"cashierReconciliations">;
    await d.w.t.run((ctx) => ctx.db.patch(d.inPaymentId, { cashierSessionId: session }));
    const c = await collection(d);
    expect((await run(d, [c])).refusals.some((r) => r.code === "TRACE_ROW_NOT_PURGEABLE")).toBe(true);
  });

  test("a kept receiptMovements row and a kept paymentIntents row naming a listed collection payment refuse (the row would be stranded)", async () => {
    const d = await world("kept-readers");
    const c = await collection(d);
    await d.w.t.run((ctx) => ctx.db.insert("receiptMovements", {
      orgId: d.w.orgId, collectionPaymentId: c, canonicalPaymentId: d.inPaymentId, customerId: d.customerId, currency: "JOD", receivedMinor: DEPOSIT_MINOR,
      initialAppliedMinor: 0, initialUnappliedMinor: DEPOSIT_MINOR, initialAllocationIds: [], occurrence: { eventType: "x", sourceType: "y", sourceId: "z", eventVersion: 1 },
      receiptPayloadVersion: 1, liabilityTreatment: "UNAPPLIED_CUSTOMER_RECEIPTS", actorId: d.w.actorId, createdAt: 1,
    }));
    const m = await run(d, [c]);
    expect(m.ok).toBe(false);
    expect(m.refusals.some((r) => r.table === "receiptMovements")).toBe(true);
    const e = await world("kept-intents");
    const c2 = await collection(e);
    await e.w.t.run((ctx) => ctx.db.insert("paymentIntents", {
      orgId: e.w.orgId, customerId: e.customerId, amountMinor: 1, currency: "JOD", provider: "p", collectionPaymentId: c2, status: "PENDING", idempotencyKey: "k-intent", createdBy: e.w.actorId, createdAt: 1, updatedAt: 1,
    } as never));
    const m2 = await run(e, [c2]);
    expect(m2.ok).toBe(false);
    expect(m2.refusals.some((r) => r.table === "paymentIntents")).toBe(true);
  });

  test("a voucher number quoted by a KEPT row refuses; the full number is searched case-insensitively in every scanned table", async () => {
    const d = await world("voucher-number");
    const v = await voucher(d, { voucherNumber: "RV-2026-000123" });
    const note = await d.w.t.run((ctx) => ctx.db.insert("tasks", { orgId: d.w.orgId, assignedTo: d.w.actorId, title: "t", description: "see receipt rv-2026-000123 for the customer", dueDate: 1, status: "PENDING" }));
    const m = await run(d, [v]);
    expect(m.refusals.some((r) => r.code === "TRACE_ROW_NOT_PURGEABLE" && r.table === "tasks")).toBe(true);
    expect(has(m, note)).toBe(false);
    // the passing twin: a different number does not match
    await d.w.t.run((ctx) => ctx.db.patch(note, { description: "see receipt rv-2026-000124" }));
    expect((await run(d, [v])).refusals).toEqual([]);
  });

  test("the passing twin: a kept row quoting only a SUFFIX of the number (not the full number) does not refuse", async () => {
    const d = await world("voucher-number-suffix");
    const v = await voucher(d, { voucherNumber: "RV-2026-000123" });
    await d.w.t.run((ctx) => ctx.db.insert("tasks", { orgId: d.w.orgId, assignedTo: d.w.actorId, title: "t", description: "ref 000123 only", dueDate: 1, status: "PENDING" }));
    const m = await run(d, [v]);
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
  });

  test("a listed id that names no trace row at all (a sale, a stale id) is APPROVED_ROW_NOT_IN_PURGE", async () => {
    const d = await world("listed-stale");
    const m = await run(d, [d.depositId]);
    expect(codes(m)).toEqual(["APPROVED_ROW_NOT_IN_PURGE"]);
  });
});

describe("legacy transactions and SETTLED canonical payments are proven, approved or not", () => {
  const approved = (d: DepositWorld, ids: string[]): string[] => [...livePayments(d), ...ids];

  test("the live IN and live OUT rows each sum to the deposit amount (several OUT rows allowed): ok when named by the owner", async () => {
    const d = await world("txn-ok");
    const a = await txn(d, "IN", 50, { isDeleted: false });
    const b = await txn(d, "OUT", 20, { isDeleted: false });
    const c = await txn(d, "OUT", 30, { isDeleted: false });
    const m = await run(d, [], approved(d, [a, b, c]));
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.idsByTable.transactions).toEqual([a, b, c].sort((x, y) => x.localeCompare(y)));
    expect(m.legacyRowsByPeriod.map((p) => [p.status, p.transactionIds.length])).toEqual([["OPEN", 3]]);
  });

  test("IN not equal to OUT refuses DEPOSIT_TRACE_PROOF even though every row is named", async () => {
    const d = await world("txn-unbalanced");
    const a = await txn(d, "IN", 50, { isDeleted: false });
    const b = await txn(d, "OUT", 40, { isDeleted: false });
    expect(codes(await run(d, [], approved(d, [a, b])))).toEqual(["DEPOSIT_TRACE_PROOF"]);
  });

  test("a row of another deposit (not a purged root) names a kept deposit: refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("txn-other-deposit");
    const other = await d.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: d.w.orgId, customerId: d.customerId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
    }));
    const stray = await txn(d, "IN", 50, { isDeleted: false, depositId: other, description: `names ${d.depositId}` });
    const m = await run(d, [], approved(d, [stray]));
    expect(m.refusals.some((r) => r.code === "DEPOSIT_TRACE_PROOF" || r.code === "SURVIVING_REFERENCE" || r.code === "SHARED_WITH_LIVE")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("a row of another category refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("txn-category");
    const a = await txn(d, "IN", 50, { isDeleted: false, category: "OTHER" });
    const b = await txn(d, "OUT", 50, { isDeleted: false });
    expect(codes(await run(d, [], approved(d, [a, b])))).toContain("DEPOSIT_TRACE_PROOF");
  });

  test("an unnamed live legacy row still refuses LEGACY_TRANSACTION_ROW (the approval is by exact id)", async () => {
    const d = await world("txn-unnamed");
    await txn(d, "IN", 50, { isDeleted: false });
    await txn(d, "OUT", 50, { isDeleted: false });
    expect(codes(await run(d))).toEqual(["LEGACY_TRANSACTION_ROW"]);
  });

  test("a legacy row in a CLOSED period refuses CLOSED_PERIOD although every journal is open", async () => {
    const d = await world("txn-closed");
    const a = await txn(d, "IN", 50, { isDeleted: true });
    await d.w.t.run((ctx) => ctx.db.patch(d.w.octPeriodId, { status: "CLOSED" }));
    // the journals are in October too: move them to the OPEN November period so only the legacy row sits in a closed period
    await d.w.t.run(async (ctx) => {
      for (const j of [d.receipt.journalId, d.refund.journalId]) await ctx.db.patch(j, { periodId: d.w.novPeriodId });
    });
    const m = await run(d, [], approved(d, [a]));
    expect(m.refusals.some((r) => r.code === "CLOSED_PERIOD" && r.table === "transactions")).toBe(true);
  });

  test("a legacy row that falls in no accounting period refuses PERIOD_UNKNOWN", async () => {
    const d = await world("txn-unknown-period");
    await txn(d, "IN", 50, { isDeleted: true, date: 1 });
    expect(codes(await run(d)).includes("PERIOD_UNKNOWN")).toBe(true);
  });

  test("canonical payments: an IN that is not the deposit's own canonicalPaymentId refuses DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("pay-wrong-in");
    const extraIn = await d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
      orgId: d.w.orgId, direction: "IN", customerId: d.customerId, method: "CASH", amountMinor: 1, currency: "JOD", scale: 3, status: "SETTLED",
      idempotencyKey: "pay-extra-in", accountingEventId: d.receipt.eventId, createdBy: d.w.actorId, createdAt: 1,
    }));
    expect(codes(await run(d, [], [...livePayments(d), extraIn]))).toEqual(["DEPOSIT_TRACE_PROOF"]);
  });

  test("canonical payments: a wrong currency or OUT rows that do not sum to the amount refuse DEPOSIT_TRACE_PROOF", async () => {
    const d = await world("pay-currency");
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { currency: "USD" }));
    expect(codes(await run(d))).toEqual(["DEPOSIT_TRACE_PROOF"]);
    const e = await world("pay-sum");
    await e.w.t.run((ctx) => ctx.db.patch(e.outPaymentId, { amountMinor: DEPOSIT_MINOR - 1 }));
    expect(codes(await run(e))).toEqual(["DEPOSIT_TRACE_PROOF"]);
  });

  test("canonical payments: several OUT rows that sum to the amount pass", async () => {
    const d = await world("pay-two-out");
    await d.w.t.run((ctx) => ctx.db.patch(d.outPaymentId, { amountMinor: 20_000 }));
    const second = await d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
      orgId: d.w.orgId, direction: "OUT", customerId: d.customerId, method: "CASH", amountMinor: 30_000, currency: "JOD", scale: 3, status: "SETTLED",
      idempotencyKey: "pay-second-out", accountingEventId: d.refund.eventId, createdBy: d.w.actorId, createdAt: 1,
    }));
    const m = await run(d, [], [...livePayments(d), second]);
    expect(m.refusals).toEqual([]);
    expect(has(m, second)).toBe(true);
  });
});

describe("a purged deposit application of a KEPT deposit must not shift the report (convex/reports.ts)", () => {
  /** A purged (cancelled, deleted) sale whose APPLICATION row names a KEPT deposit that has one legacy IN receipt. */
  const keptDepositApplication = async (suffix: string, receipt: Record<string, unknown>) => {
    const w = await seedWorld(suffix);
    const { saleId, keptDeposit } = await w.t.run(async (ctx) => {
      const app = (await ctx.db.get(w.targets[0].applicationId as Id<"financeApplications">))!;
      const sale = await ctx.db.insert("sales", {
        orgId: w.orgId, vehicleId: app.vehicleId, customerId: app.customerId, salespersonId: w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true,
      } as never);
      const dep = await ctx.db.insert("deposits", {
        orgId: w.orgId, customerId: app.customerId, vehicleId: app.vehicleId, amount: 50, amountMinor: DEPOSIT_MINOR, currency: "JOD", status: "APPLIED", holdActive: false,
        createdBy: w.actorId, createdAt: 1,
      });
      await ctx.db.insert("depositApplications", {
        orgId: w.orgId, depositId: dep, vehicleId: app.vehicleId, saleId: sale, customerId: app.customerId, amountMinor: DEPOSIT_MINOR, currency: "JOD",
        treatment: "CUSTOMER_RECEIVABLE", eventType: "DEPOSIT_APPLIED", eventSourceType: "deposit", eventSourceId: "s", eventVersion: 1, eventIdempotencyKey: `k-${suffix}`,
        status: "REVERSED", appliedAt: 1, appliedBy: w.actorId,
      });
      await ctx.db.insert("transactions", {
        orgId: w.orgId, type: "IN", amount: 50, date: OCT_20, category: "DEPOSIT", description: "kept receipt", depositId: dep, ...receipt,
      } as never);
      return { saleId: sale, keptDeposit: dep };
    });
    return { w, saleId, keptDeposit, m: await preview(w, { saleIds: [saleId] }) };
  };

  test("the kept deposit receipt is NOT excluded from revenue: refuses KEPT_DEPOSIT_REPORT_SHIFT", async () => {
    const { m, keptDeposit } = await keptDepositApplication("report-absent", {});
    expect(codes(m)).toEqual(["KEPT_DEPOSIT_REPORT_SHIFT"]);
    expect(has(m, keptDeposit)).toBe(false);
  });

  test("twin: the receipt is excludedFromRevenue = true: the application leaves", async () => {
    const { m } = await keptDepositApplication("report-flag", { excludedFromRevenue: true });
    expect(m.refusals).toEqual([]);
    expect(m.idsByTable.depositApplications?.length).toBe(1);
  });

  test("twin: the receipt is deleted: the application leaves", async () => {
    const { m } = await keptDepositApplication("report-deleted", { isDeleted: true });
    expect(m.refusals).toEqual([]);
  });

  test("excludedFromRevenue = false does not count as excluded", async () => {
    const { m } = await keptDepositApplication("report-false", { excludedFromRevenue: false });
    expect(codes(m)).toEqual(["KEPT_DEPOSIT_REPORT_SHIFT"]);
  });
});

describe("protected ids never enter the purge", () => {
  test("a protected id that is the deposit root itself refuses PROTECTED_ROW_IN_PURGE", async () => {
    const d = await world("protected-root");
    const m = await run(d, [], livePayments(d), [d.depositId]);
    expect(m.refusals.some((r) => r.code === "PROTECTED_ROW_IN_PURGE")).toBe(true);
    expect(m.ok).toBe(false);
  });

  test("a protected id named by a purged row (a typed id field) refuses PROTECTED_ROW_IN_PURGE", async () => {
    const d = await world("protected-named");
    const real = await d.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: d.w.orgId, customerId: d.customerId, amount: 88, amountMinor: 88_000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
    }));
    const v = await voucher(d, { descriptionAr: `copy of ${real}` });
    const m = await run(d, [v], livePayments(d), [real]);
    expect(m.refusals.some((r) => r.code === "PROTECTED_ROW_IN_PURGE")).toBe(true);
  });

  test("a protected id listed in an approval list refuses APPROVED_ROW_NOT_IN_PURGE", async () => {
    const d = await world("protected-approved");
    const real = await d.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: d.w.orgId, customerId: d.customerId, amount: 88, amountMinor: 88_000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
    }));
    const m = await run(d, [], [...livePayments(d), real], [real]);
    expect(m.refusals.some((r) => r.code === "APPROVED_ROW_NOT_IN_PURGE")).toBe(true);
  });

  test("the three real refunded deposits (no quote, vehicle or claim) never enter the set; listing them gives APPROVED_ROW_NOT_IN_PURGE", async () => {
    const d = await world("real-three");
    const reals: Id<"deposits">[] = [];
    for (const [amount, minor] of [[88, 88_000], [100, 100_000], [50, 50_000]] as const) {
      reals.push(await d.w.t.run((ctx) => ctx.db.insert("deposits", {
        orgId: d.w.orgId, customerId: d.customerId, amount, amountMinor: minor, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
      })));
    }
    const m = await run(d, [], livePayments(d), []);
    expect(m.ok).toBe(true);
    expect(reals.some((id) => has(m, id))).toBe(false);
    const listed = await run(d, reals, [...livePayments(d), ...reals], reals);
    expect(listed.ok).toBe(false);
    expect(codes(listed)).toContain("APPROVED_ROW_NOT_IN_PURGE");
    expect(reals.some((id) => has(listed, id))).toBe(false);
  });
});

describe("the consumed-approval ledger (f)", () => {
  test("an approved live row id that is not in the purge, and one that is in a purged-but-not-live row, give APPROVED_ROW_NOT_IN_PURGE", async () => {
    const d = await world("ledger-stale");
    const m = await run(d, [], [...livePayments(d), d.w.targets[1].applicationId]);
    expect(codes(m)).toEqual(["APPROVED_ROW_NOT_IN_PURGE"]);
  });

  test("an approved id that lifts nothing (the deposit root itself is not a live-state row) is stale too", async () => {
    const d = await world("ledger-root");
    expect(codes(await run(d, [], [...livePayments(d), d.depositId]))).toEqual(["APPROVED_ROW_NOT_IN_PURGE"]);
  });
});

describe("mutation controls of the 1d proofs (each pins one guard that no other test reached)", () => {
  test("the organization equality of a trace row is the first rule of its proof (a row of another organization is never proven)", () => {
    const foreignRow = { _id: "x", orgId: "other-org" } as never;
    const view = { orgId: "this-org" } as never;
    expect(traceWhy("paymentVouchers", foreignRow, view)).toBe("the row belongs to another organization");
  });

  test("a protected id listed in an approval list is reported on its own line (table protectedIds), not only as a stale approval", async () => {
    const d = await world("protected-listed");
    const real = await d.w.t.run((ctx) => ctx.db.insert("deposits", {
      orgId: d.w.orgId, customerId: d.customerId, amount: 1, amountMinor: 1000, currency: "JOD", status: "REFUNDED", holdActive: false, createdBy: d.w.actorId, createdAt: 1,
    }));
    const m = await run(d, [], [...livePayments(d), real], [real]);
    expect(m.refusals.some((r) => r.code === "APPROVED_ROW_NOT_IN_PURGE" && r.table === "protectedIds")).toBe(true);
  });

  test("a purged legacy deposit row that names a KEPT sale never joins (the closure holds it back as SHARED_WITH_LIVE), so no proof can see it", async () => {
    const d = await world("txn-kept-sale");
    const sale = await foreign(d, "saleId");
    const a = await txn(d, "IN", 50, { isDeleted: true, saleId: sale });
    const m = await run(d, [], [...livePayments(d), a]);
    expect(has(m, a)).toBe(false);
    expect(m.ok).toBe(false);
  });
});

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
