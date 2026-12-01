import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import { makeDepositFixture, type DepositWorld } from "../test-utils/purgeDeposits1dFixture";
import { preview, type Manifest } from "../test-utils/purgePreview";
import type { Id } from "./_generated/dataModel";
import { checkOutboundReferences } from "./utils/purgeOutbound";
import { PurgeSet, TokenIndex, type ManifestRefusal, type Row } from "./utils/purgeSurvivors";
import { outboundEdges } from "../scripts/purgeOutboundEdges";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 4 (B4): a purged row names a KEPT row of a purge-target table. The outbound proof
 * refuses it whatever the owner approved. Each end-to-end case is a reviewer reproduction (SA2, SAR, SB); the unit cases
 * pin the rule for EVERY typed id edge the schema holds (enumerated from the schema, not listed by hand). Read-only.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { world } = makeDepositFixture(seedWorld);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

const run = (d: DepositWorld, live: string[]): Promise<Manifest> =>
  preview(d.w, { depositIds: [d.depositId] }, [], live, [], { approvedTraceIds: [], protectedIds: [] });
const base = (d: DepositWorld): string[] => [d.inPaymentId, d.outPaymentId];
const codesOf = (m: Manifest, table: string): string[] => m.refusals.filter((r) => r.table === table).map((r) => r.code);
const outbound = (m: Manifest, table: string): boolean => codesOf(m, table).includes("OUTBOUND_REFERENCE_KEPT");

const insertReceivable = (d: DepositWorld, over: Record<string, unknown> = {}): Promise<Id<"receivableDocuments">> => d.w.t.run((ctx) => ctx.db.insert("receivableDocuments", {
  orgId: d.w.orgId, documentType: "INVOICE", documentNumber: "R-1", payerType: "CUSTOMER", customerId: d.customerId, sourceType: "SALE", sourceId: "kept-source-1",
  originalAmountMinor: 100_000, currency: "JOD", scale: 3, issueDate: 1, dueDate: 2, status: "PARTIALLY_PAID", createdAt: 1, createdBy: d.w.actorId, ...over,
} as never));
const insertAllocation = (d: DepositWorld, paymentId: string, documentId: string, over: Record<string, unknown> = {}): Promise<Id<"paymentAllocations">> => d.w.t.run((ctx) => ctx.db.insert("paymentAllocations", {
  orgId: d.w.orgId, paymentId, receivableDocumentId: documentId, amountMinor: 50_000, currency: "JOD", scale: 3, allocationDate: 1, status: "ACTIVE", createdBy: d.w.actorId, createdAt: 1, ...over,
} as never));

describe("B4: a purged allocation may not leave a kept receivable's figure changed", () => {
  test("SA2: an ACTIVE allocation of the deposit's own payment to a KEPT receivable refuses even with its id approved", async () => {
    const d = await world("b4-sa2");
    const doc = await insertReceivable(d);
    const allocation = await insertAllocation(d, d.inPaymentId, doc);
    const m = await run(d, [...base(d), allocation]);
    expect(m.ok).toBe(false);
    expect(outbound(m, "paymentAllocations")).toBe(true);
    expect((m.idsByTable.receivableDocuments ?? []).includes(doc)).toBe(false);
  });

  test("SAR: a REVERSED pair (original + marker) onto a KEPT receivable refuses, with nothing approved beyond the payments", async () => {
    const d = await world("b4-sar");
    const doc = await insertReceivable(d);
    const original = await insertAllocation(d, d.inPaymentId, doc, { status: "REVERSED" });
    const marker = await insertAllocation(d, d.inPaymentId, doc, { status: "REVERSED", reversalOfAllocationId: original });
    await d.w.t.run((ctx) => ctx.db.patch(original, { reversedByAllocationId: marker }));
    const m = await run(d, base(d));
    expect(m.ok).toBe(false);
    expect(outbound(m, "paymentAllocations")).toBe(true);
  });

  test("SB: a KEPT payment of another customer allocated to a receivable the purge takes refuses (mirror), id approved", async () => {
    const d = await world("b4-sb");
    const doc = await insertReceivable(d, { status: "CANCELLED", sourceType: "DEPOSIT", sourceId: d.depositId });
    const keptPayment = await d.w.t.run((ctx) => ctx.db.insert("canonicalPayments", {
      orgId: d.w.orgId, direction: "IN", payerType: "CUSTOMER", method: "CASH", amountMinor: 70_000, currency: "JOD", scale: 3, status: "SETTLED",
      idempotencyKey: "b4-sb-kept", externalReference: "kept receipt", receivedAt: 1, createdBy: d.w.actorId, createdAt: 1,
    } as never));
    const allocation = await insertAllocation(d, keptPayment, doc);
    const m = await run(d, [...base(d), allocation]);
    expect(m.ok).toBe(false);
    expect(outbound(m, "paymentAllocations")).toBe(true);
  });

  test("control: an allocation whose payment and document are BOTH purged is not an outbound reference", async () => {
    const d = await world("b4-ctl");
    const doc = await insertReceivable(d, { status: "CANCELLED", sourceType: "DEPOSIT", sourceId: d.depositId });
    const allocation = await insertAllocation(d, d.inPaymentId, doc, { status: "REVERSED" });
    const m = await run(d, base(d));
    expect(codesOf(m, "paymentAllocations")).not.toContain("OUTBOUND_REFERENCE_KEPT");
    expect((m.idsByTable.paymentAllocations ?? []).includes(allocation)).toBe(true);
  });
});

describe("B4: the rule holds for every typed id edge of every purgeable table (enumerated from the schema)", () => {
  const edges = outboundEdges();
  const mustBePurged = edges.filter((e) => e.verdict === "MUST_BE_PURGED");
  const allowed = edges.filter((e) => e.verdict !== "MUST_BE_PURGED");

  const attempt = (table: string, keptTable: string, keptInSet: boolean, shared: ReadonlyMap<string, string> = new Map()): ManifestRefusal[] => {
    const purged: Row = { _id: "purgedrow000001", note: "keptrow0000001" };
    const kept: Row = { _id: "keptrow0000001" };
    const set = new PurgeSet();
    set.add(table, purged._id);
    if (keptInSet) set.add(keptTable, kept._id);
    const rows = new Map<string, Row[]>([[table, [purged]], [keptTable, table === keptTable ? [purged, kept] : [kept]]]);
    const out: ManifestRefusal[] = [];
    checkOutboundReferences(set, rows, new TokenIndex(), shared, out);
    return out;
  };

  test("the enumeration is not empty and has both verdicts", () => {
    expect(mustBePurged.length).toBeGreaterThan(20);
    expect(allowed.length).toBeGreaterThan(20);
    expect(edges.some((e) => e.verdict === "COVERED")).toBe(true);
  });

  test.each(mustBePurged.map((e) => [`${e.table}.${e.path} -> ${e.target}`, e.table, e.target]))("%s: a kept target refuses, an in-set target does not", (_label, table, target) => {
    const refused = attempt(table, target, false);
    expect(refused.map((r) => r.code)).toEqual(["OUTBOUND_REFERENCE_KEPT"]);
    expect(refused[0].table).toBe(table);
    expect(attempt(table, target, true)).toEqual([]);
  });

  test("a purged row already refused as SHARED_WITH_LIVE is not judged twice (mutation control for the shared skip)", () => {
    expect(attempt("sales", "financeApplications", false, new Map([["purgedrow000001", "sales"]]))).toEqual([]);
    expect(attempt("sales", "financeApplications", false).map((r) => r.code)).toEqual(["OUTBOUND_REFERENCE_KEPT"]);
  });

  test.each(allowed.map((e) => [`${e.table}.${e.path} -> ${e.target}`, e.table, e.target]))("%s: a kept descriptive or covered target is not this rule's business", (_label, table, target) => {
    expect(attempt(table, target, false)).toEqual([]);
  });
});
