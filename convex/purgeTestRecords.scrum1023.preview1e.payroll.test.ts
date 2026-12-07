import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorld as seedWorldWith, OCT_20 } from "../test-utils/scrum987Fixture";
import type { World } from "../test-utils/scrum987Fixture";
import { codes, preview, reverseDeal, type Manifest } from "../test-utils/purgePreview";
import type { Doc, Id } from "./_generated/dataModel";

/**
 * SCRUM-1023 phase 1e-A: a purged (CANCELLED, never paid) payroll item that lists a KEPT deal commission line.
 * The edge payrollItems -> dealCommissionLines is COVERED by provePayrollRun, which refuses PAYROLL_ITEM_LINE_SETTLED when
 * ANY token of a purged item resolves to a kept line that carries payment evidence (payrollItemId, paidAt or paidBy).
 * Approval fields of the run or of its items are payment evidence too (PAYROLL_RUN_PAYMENT_EVIDENCE).
 * Base world: deal 0 fully reversed, so a refusal comes only from the one fact a test adds.
 */

const MODULES = import.meta.glob("./**/*.*s");
const seedWorld = (suffix: string) => seedWorldWith(MODULES, suffix, {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(OCT_20));
});
afterEach(() => { vi.useRealTimers(); });

// A TABLE name held in a constant: pilotConfigParity reads a string call argument equal to a pilot module basename as a mock.
const COMMISSION_LINES = "dealCommissionLines" as const;

const has = (m: Manifest, id: string): boolean => Object.values(m.idsByTable).flat().includes(id);

interface PayWorld {
  w: World;
  purgedSale: Id<"sales">;
  keptSale: Id<"sales">;
  purgedLine: Id<"dealCommissionLines">;
  keptLine: Id<"dealCommissionLines">;
  runId: Id<"payrollRuns">;
  itemId: Id<"payrollItems">;
  keptRunId: Id<"payrollRuns">;
  keptItemId: Id<"payrollItems">;
}

/**
 * Production shape: a CANCELLED root run whose item lists one purged line (of a purged sale) and one kept unpaid line (of a
 * real sale); two other CANCELLED runs that stay list the same kept line (one is built here, it is enough to show the line is shared).
 */
async function payWorld(suffix: string, opts: { withKeptLine?: boolean } = {}): Promise<PayWorld> {
  const w = await seedWorld(suffix);
  await reverseDeal(w, 0);
  const ids = await w.t.run(async (ctx) => {
    const app =(await ctx.db.get(w.targets[0].applicationId as Id<"financeApplications">))!;
    const keptApp = (await ctx.db.get(w.targets[1].applicationId as Id<"financeApplications">))!;
    const purgedSale = await ctx.db.insert("sales", {
      orgId: w.orgId, vehicleId: app.vehicleId, customerId: app.customerId, salespersonId: w.actorId, salePrice: 1, saleDate: 1, status: "CANCELLED", isDeleted: true,
    } as never);
    const keptSale = await ctx.db.insert("sales", {
      orgId: w.orgId, vehicleId: keptApp.vehicleId, customerId: keptApp.customerId, salespersonId: w.actorId, salePrice: 10_500, saleDate: Date.now(), status: "COMPLETED",
    } as never);
    const line = (saleId: Id<"sales">) => ctx.db.insert(COMMISSION_LINES, { orgId: w.orgId, saleId, kind: "SALE", employeeId: w.actorId, amountMinor: 100, currency: "JOD", createdBy: w.actorId });
    const purgedLine = await line(purgedSale);
    const keptLine = await line(keptSale);
    const makeRun = async (lineIds: Id<"dealCommissionLines">[], extra: Partial<Doc<"payrollRuns">> = {}) => {
      const runId = await ctx.db.insert("payrollRuns", {
        orgId: w.orgId, periodYear: 2026, periodMonth: 10, currency: "JOD", status: "CANCELLED", totalGrossMinor: 100, totalNetMinor: 100,
        cancelledBy: w.actorId, cancelledAt: 2, createdAt: 1, updatedAt: 2, ...extra,
      });
      const itemId = await ctx.db.insert("payrollItems", {
        orgId: w.orgId, runId, userId: w.actorId, baseSalaryMinor: 0, commissionMinor: 100, otherEarningsMinor: 0, advanceDeductionMinor: 0,
        otherDeductionMinor: 0, grossMinor: 100, netMinor: 100, currency: "JOD", commissionSaleIds: [], commissionLineIds: lineIds, createdAt: 1,
      });
      return { runId, itemId };
    };
    const root = await makeRun(opts.withKeptLine === false ? [purgedLine] : [purgedLine, keptLine]);
    const kept = await makeRun([keptLine]);
    return { purgedSale, keptSale, purgedLine, keptLine, runId: root.runId, itemId: root.itemId, keptRunId: kept.runId, keptItemId: kept.itemId };
  });
  return { w, ...ids };
}

const roots = (p: PayWorld) => ({ saleIds: [p.purgedSale], payrollRunIds: [p.runId] });

describe("1e-A: a purged payroll item that lists a kept deal commission line", () => {
  test("production shape: ok, the purged line leaves, the kept line and the kept item do not", async () => {
    const p = await payWorld("1e-pay-ok");
    const m = await preview(p.w, roots(p));
    expect(m.refusals).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.idsByTable.payrollItems).toEqual([p.itemId]);
    expect(has(m, p.purgedLine)).toBe(true);
    expect(has(m, p.keptLine)).toBe(false);
    expect(has(m, p.keptItemId)).toBe(false);
    expect(has(m, p.keptRunId)).toBe(false);
  });

  test("control: the same world without the kept line is ok", async () => {
    const p = await payWorld("1e-pay-control", { withKeptLine: false });
    const m = await preview(p.w, roots(p));
    expect(m.refusals).toEqual([]);
    expect(has(m, p.keptLine)).toBe(false);
  });

  test("a kept line with paidAt set and no payrollItemId refuses PAYROLL_ITEM_LINE_SETTLED", async () => {
    const p = await payWorld("1e-pay-paidat");
    await p.w.t.run((ctx) => ctx.db.patch(p.keptLine, { paidAt: 5 }));
    const m = await preview(p.w, roots(p));
    expect(codes(m)).toEqual(["PAYROLL_ITEM_LINE_SETTLED"]);
    expect(m.ok).toBe(false);
  });

  test("a kept line with paidBy set refuses PAYROLL_ITEM_LINE_SETTLED", async () => {
    const p = await payWorld("1e-pay-paidby");
    await p.w.t.run((ctx) => ctx.db.patch(p.keptLine, { paidBy: p.w.actorId }));
    expect(codes(await preview(p.w, roots(p)))).toEqual(["PAYROLL_ITEM_LINE_SETTLED"]);
  });

  test("a kept line whose payrollItemId names the purged item refuses (the existing payment-evidence code)", async () => {
    const p = await payWorld("1e-pay-itemid");
    await p.w.t.run((ctx) => ctx.db.patch(p.keptLine, { payrollItemId: p.itemId }));
    const m = await preview(p.w, roots(p));
    expect(m.ok).toBe(false);
    expect(codes(m)).toContain("PAYROLL_RUN_PAYMENT_EVIDENCE");
  });

  test("a kept line whose payrollItemId names ANOTHER (kept) item refuses PAYROLL_ITEM_LINE_SETTLED", async () => {
    const p = await payWorld("1e-pay-otheritem");
    await p.w.t.run((ctx) => ctx.db.patch(p.keptLine, { payrollItemId: p.keptItemId }));
    expect(codes(await preview(p.w, roots(p)))).toEqual(["PAYROLL_ITEM_LINE_SETTLED"]);
  });

  test("every token of the item is judged, not only commissionLineIds: a kept settled line named in another field refuses", async () => {
    const p = await payWorld("1e-pay-token", { withKeptLine: false });
    await p.w.t.run(async (ctx) => {
      await ctx.db.patch(p.keptLine, { paidAt: 5 });
      // The id sits in a free-text field (currency), not in commissionLineIds: the rule reads tokens and cannot tell which field one came from.
      await ctx.db.patch(p.itemId, { currency: `JOD ${p.keptLine}` });
    });
    expect(codes(await preview(p.w, roots(p)))).toEqual(["PAYROLL_ITEM_LINE_SETTLED"]);
  });

  test("an item of a KEPT run that names a purged sale and a kept line still refuses as today (SURVIVING_REFERENCE)", async () => {
    const p = await payWorld("1e-pay-keptrun");
    await p.w.t.run((ctx) => ctx.db.patch(p.keptItemId, { commissionSaleIds: [p.purgedSale] }));
    const m = await preview(p.w, roots(p));
    expect(m.ok).toBe(false);
    expect(codes(m)).toEqual(["SURVIVING_REFERENCE"]);
    expect(has(m, p.keptItemId)).toBe(false);
  });

  test.each([["approvedAt", { approvedAt: 3 }], ["approvedBy", { approvedAt: undefined, approvedBy: "ACTOR" }], ["approvedGrossMinor", { approvedGrossMinor: 100 }], ["approvedNetMinor", { approvedNetMinor: 100 }]] as const)(
    "a root run with %s refuses PAYROLL_RUN_PAYMENT_EVIDENCE", async (_name, patch) => {
      const p = await payWorld(`1e-pay-run-${_name}`);
      const fields = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === "ACTOR" ? p.w.actorId : v]));
      await p.w.t.run((ctx) => ctx.db.patch(p.runId, fields as Partial<Doc<"payrollRuns">>));
      const m = await preview(p.w, roots(p));
      expect(codes(m)).toEqual(["PAYROLL_RUN_PAYMENT_EVIDENCE"]);
    });

  test.each(["approvedGrossMinor", "approvedNetMinor"] as const)("an item of the root run with %s refuses PAYROLL_RUN_PAYMENT_EVIDENCE", async (field) => {
    const p = await payWorld(`1e-pay-item-${field}`);
    await p.w.t.run((ctx) => ctx.db.patch(p.itemId, { [field]: 100 }));
    expect(codes(await preview(p.w, roots(p)))).toEqual(["PAYROLL_RUN_PAYMENT_EVIDENCE"]);
  });

  test("a PURGED line of a purged sale that carries paidAt is not this rule's business (the kept-line rule judges kept lines only)", async () => {
    const p = await payWorld("1e-pay-purged-paid");
    await p.w.t.run((ctx) => ctx.db.patch(p.purgedLine, { paidAt: 5 }));
    const m = await preview(p.w, roots(p));
    expect(codes(m)).not.toContain("PAYROLL_ITEM_LINE_SETTLED");
  });
});