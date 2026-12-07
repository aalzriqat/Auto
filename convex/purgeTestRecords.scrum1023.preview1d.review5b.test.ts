import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import type { World } from "../test-utils/scrum987Fixture";
import { makeFixture } from "../test-utils/purgeCommitments1cFixture";
import { cloneEntry, codes, dealEvents, openOctober, preview, reverseDeal, type Manifest } from "../test-utils/purgePreview";
import type { Doc, Id } from "./_generated/dataModel";
import { checkOutboundReferences } from "./utils/purgeOutbound";
import { PurgeSet, TokenIndex, type ManifestRefusal, type Row } from "./utils/purgeSurvivors";

/**
 * SCRUM-1023 Phase 1d, REVIEW ROUND 5 (B5, class closure): every entry of OUTBOUND_COVERED (convex/utils/purgeOutbound.ts)
 * says "another proof judges these fields". Each test below builds the UNSAFE shape of exactly that edge (a live or unsettled
 * purged row on a KEPT target, its id approved where an approval exists) and asserts the named proof refuses it. The
 * depositApplications->deposits entry is tested in review5.test.ts. accountingEvents->accountingEvents had no entry whose proof
 * judged a kept event named outside the reversal fields: it was DELETED, so that edge fails closed (E1 below).
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});
const { base, deposit, claim } = makeFixture(seedWorld);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

// The name of a TABLE: pilotConfigParity reads a string call argument equal to a pilot module basename as a mock of that module.
const COMMISSION_LINES = "dealCommissionLines" as const;
const outbound = (m: Manifest): boolean => codes(m).includes("OUTBOUND_REFERENCE_KEPT");

describe("vehicleCommitmentClaims.depositId -> deposits (checkClaimReferences / checkClaim)", () => {
  test("an ACTIVE claim whose evidence deposit is kept and HELD refuses COMMITMENT_EVIDENCE_LIVE, its id approved", async () => {
    const b = await base("b5-claim-deposit");
    const id = await claim(b, await deposit(b, "HELD", { holdActive: true }));
    const m = await preview(b.w, { saleIds: [b.sale] }, [], [id]);
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain("COMMITMENT_EVIDENCE_LIVE");
  });

  test("control: the same claim on a REFUNDED kept deposit leaves", async () => {
    const b = await base("b5-claim-deposit-ok");
    const id = await claim(b, await deposit(b, "REFUNDED"));
    const m = await preview(b.w, { saleIds: [b.sale] });
    expect(m.refusals).toEqual([]);
    expect(m.idsByTable.vehicleCommitmentClaims).toEqual([id]);
  });
});

describe("vehicleCommitmentClaims.applicationId -> financeApplications (checkClaimReferences / checkClaim)", () => {
  test("an ACTIVE FINANCE claim naming a kept APPROVED application refuses COMMITMENT_EVIDENCE_LIVE, its id approved", async () => {
    const b = await base("b5-claim-app");
    await b.w.t.run((ctx) => ctx.db.patch(b.app._id, { status: "APPROVED" }));
    const id = await claim(b, "" as Id<"deposits">, { evidenceKind: "FINANCE", applicationId: b.app._id, depositId: undefined });
    const m = await preview(b.w, { saleIds: [b.sale] }, [], [id]);
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain("COMMITMENT_EVIDENCE_LIVE");
  });

  test("control: the same claim on a kept CANCELLED application leaves", async () => {
    const b = await base("b5-claim-app-ok");
    await b.w.t.run((ctx) => ctx.db.patch(b.app._id, { status: "CANCELLED" }));
    const id = await claim(b, "" as Id<"deposits">, { evidenceKind: "FINANCE", applicationId: b.app._id, depositId: undefined });
    const m = await preview(b.w, { saleIds: [b.sale] });
    expect(m.refusals).toEqual([]);
    expect(m.idsByTable.vehicleCommitmentClaims).toEqual([id]);
  });
});

describe("payrollItems.commissionSaleIds[] -> sales (provePayrollRun, ruling B)", () => {
  async function reversedWorld(suffix: string) {
    const w = await seedWorld(suffix);
    await reverseDeal(w, 0);
    return w;
  }
  /** A CANCELLED run whose item names a KEPT sale; `extra` makes the run unsettled. */
  async function run(w: World, extra: Partial<Doc<"payrollRuns">> = {}) {
    return await w.t.run(async (ctx) => {
      const app = (await ctx.db.get(w.targets[1].applicationId as Id<"financeApplications">))!;
      const keptSale = await ctx.db.insert("sales", {
        orgId: w.orgId, vehicleId: app.vehicleId, customerId: app.customerId, salespersonId: w.actorId, salePrice: 10_500, saleDate: Date.now(), status: "COMPLETED",
      } as never);
      const runId = await ctx.db.insert("payrollRuns", {
        orgId: w.orgId, periodYear: 2026, periodMonth: 10, currency: "JOD", status: "CANCELLED", totalGrossMinor: 100, totalNetMinor: 100,
        cancelledBy: w.actorId, cancelledAt: 2, createdAt: 1, updatedAt: 2, ...extra,
      });
      const itemId = await ctx.db.insert("payrollItems", {
        orgId: w.orgId, runId, userId: w.actorId, baseSalaryMinor: 0, commissionMinor: 100, otherEarningsMinor: 0, advanceDeductionMinor: 0,
        otherDeductionMinor: 0, grossMinor: 100, netMinor: 100, currency: "JOD", commissionSaleIds: [keptSale], createdAt: 1,
      });
      return { runId, itemId, keptSale };
    });
  }

  test("control: an unsettled-nothing run whose item names a kept sale leaves, the kept sale stays", async () => {
    const w = await reversedWorld("b5-pay-ok");
    const r = await run(w);
    const m = await preview(w, { payrollRunIds: [r.runId] });
    expect(m.refusals).toEqual([]);
    expect(Object.values(m.idsByTable).flat()).not.toContain(r.keptSale);
  });

  test("the run carries paid fields: refuses PAYROLL_RUN_PAYMENT_EVIDENCE although the item only names a sale", async () => {
    const w = await reversedWorld("b5-pay-paid");
    const r = await run(w, { paidAt: 5, paidBy: w.actorId, paidMethod: "CASH" });
    const m = await preview(w, { payrollRunIds: [r.runId] });
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain("PAYROLL_RUN_PAYMENT_EVIDENCE");
  });

  test("a POSTED, unreversed accrual names the item: refuses PAYROLL_RUN_LEDGER_EFFECT", async () => {
    const w = await reversedWorld("b5-pay-ledger");
    await openOctober(w);
    const r = await run(w);
    const source = (await dealEvents(w, 1))[0];
    await cloneEntry(w, source._id, "accrual-1", false, { itemId: r.itemId, runId: r.runId, amountMinor: 100 }, "PAYROLL_ACCRUED");
    const m = await preview(w, { payrollRunIds: [r.runId] });
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain("PAYROLL_RUN_LEDGER_EFFECT");
  });

  test("a KEPT commission line of the kept sale that names the item (the sale's commission was settled through it) does not reach ok", async () => {
    const w = await reversedWorld("b5-pay-line");
    const r = await run(w);
    await w.t.run((ctx) => ctx.db.insert(COMMISSION_LINES, {
      orgId: w.orgId, saleId: r.keptSale, kind: "SALE", employeeId: w.actorId, amountMinor: 100, currency: "JOD", createdBy: w.actorId, paidAt: 3, paidBy: w.actorId, payrollItemId: r.itemId,
    }));
    const m = await preview(w, { payrollRunIds: [r.runId] });
    expect(m.ok).toBe(false);
  });
});

describe("accountingEvents -> accountingEvents (entry deleted: the edge fails closed)", () => {
  async function reversedWorld(suffix: string) {
    const w = await seedWorld(suffix);
    await reverseDeal(w, 0);
    return { w, app: w.targets[0].applicationId };
  }

  test("E1: a purged event whose PAYLOAD names a kept event of another deal refuses OUTBOUND_REFERENCE_KEPT", async () => {
    const { w, app } = await reversedWorld("b5-event-payload");
    const mine = (await dealEvents(w, 0))[0];
    const kept = (await dealEvents(w, 1))[0];
    await w.t.run((ctx) => ctx.db.patch(mine._id, { payload: { ...((mine.payload as object | undefined) ?? {}), relatedEvent: kept._id } }));
    const m = await preview(w, { applicationIds: [app] });
    expect(m.ok).toBe(false);
    expect(outbound(m)).toBe(true);
  });

  test("E2: a purged event whose reversal field names a kept event does not reach ok", async () => {
    const { w, app } = await reversedWorld("b5-event-reversal");
    const events = await dealEvents(w, 0);
    const reversed = events.find((e) => e.reversedByEventId !== undefined) ?? events[0];
    const kept = (await dealEvents(w, 1))[0];
    await w.t.run((ctx) => ctx.db.patch(reversed._id, { reversedByEventId: kept._id }));
    const m = await preview(w, { applicationIds: [app] });
    expect(m.ok).toBe(false);
  });

  test("control: the untouched reversed deal leaves with no refusal", async () => {
    const { w, app } = await reversedWorld("b5-event-ok");
    const m = await preview(w, { applicationIds: [app] });
    expect(m.refusals).toEqual([]);
  });
});

describe("the outbound rule reads every id-shaped token, not only top-level string fields", () => {
  const KEPT = "keptreceivable01";
  const judge = (over: Record<string, unknown>): number => {
    const set = new PurgeSet();
    set.add("paymentAllocations", "allocation000001");
    const row: Row = { _id: "allocation000001", ...over };
    const rows = new Map<string, Row[]>([["paymentAllocations", [row]], ["receivableDocuments", [{ _id: KEPT }]]]);
    const out: ManifestRefusal[] = [];
    checkOutboundReferences(set, rows, new TokenIndex(), new Map(), out);
    return out.length;
  };

  test("a top-level id, an id in a nested object and an id in an array each refuse; an unrelated row does not", () => {
    expect(judge({ receivableDocumentId: KEPT })).toBe(1);
    expect(judge({ meta: { deep: { ref: KEPT } } })).toBe(1);
    expect(judge({ refs: ["unrelated000001", KEPT] })).toBe(1);
    expect(judge({ note: "nothing here" })).toBe(0);
  });
});