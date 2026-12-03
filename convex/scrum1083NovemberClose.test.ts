// @vitest-environment node
// NON-PILOT-CERTIFYING: the one-time door posts partner and payroll movements the pilot switches keep closed; it is not a pilot door and certifies nothing about them.
// SCRUM-1083 (commit 5): the one-time November 2026 close door, run against a fixture that reproduces the pinned production baseline
// of 30/11/2026 (ledger, payroll inputs, advances, commissions, partners, payable). Every production id is remapped to a fixture row.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { applyRef, planRef, seedDoorWorld, type DoorWorld } from "../test-utils/scrum1083DoorFixture";
import { DEC_2_NOON, HARNESS_MODULES } from "../test-utils/scrum1083Fixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import schema from "./schema";
import { netByCode } from "./utils/scrum1083DoorLedger";
import { SCRUM1083_DOOR_PRODUCTION, type DoorTargets } from "./utils/scrum1083DoorTargets";
import { SCRUM1083_PAID_AT, type PartnerMovementTarget } from "./utils/scrum1083Targets";

const allow = vi.hoisted(() => ({
  door: undefined as unknown, org: undefined as string | undefined, movements: undefined as unknown, increase: undefined as unknown,
}));
vi.mock("./utils/scrum1083DoorTargets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083DoorTargets")>();
  return { ...actual, get SCRUM1083_DOOR() { return (allow.door as DoorTargets | undefined) ?? actual.SCRUM1083_DOOR; } };
});
vi.mock("./utils/scrum1083Targets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1083Targets")>();
  return {
    ...actual,
    get SCRUM1083_ORG_ID() { return allow.org ?? actual.SCRUM1083_ORG_ID; },
    get SCRUM1083_PARTNER_MOVEMENTS() { return (allow.movements as ReadonlyArray<PartnerMovementTarget> | undefined) ?? actual.SCRUM1083_PARTNER_MOVEMENTS; },
    get SCRUM1083_PAYABLE_INCREASE() { return (allow.increase as typeof actual.SCRUM1083_PAYABLE_INCREASE | undefined) ?? actual.SCRUM1083_PAYABLE_INCREASE; },
  };
});
const MODULES = { ...import.meta.glob("./**/*.*s"), ...HARNESS_MODULES };
const allTables = Object.keys(schema.tables);
const CONFIRM = "SCRUM-1083";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(DEC_2_NOON));
});
afterEach(() => {
  vi.useRealTimers();
  allow.door = undefined; allow.org = undefined; allow.movements = undefined; allow.increase = undefined;
});

let counter = 0;
async function world(): Promise<DoorWorld> {
  counter += 1;
  const w = await seedDoorWorld(MODULES, `d${counter}`);
  allow.door = w.targets; allow.org = String(w.orgId); allow.movements = w.movements; allow.increase = w.increase;
  return w;
}
const apply = (w: DoorWorld, mode: "rehearse" | "apply") => w.t.mutation(applyRef, { actorId: w.ownerId, confirm: CONFIRM, mode });
const problems = async (w: DoorWorld) => (await w.t.query(planRef, { confirm: CONFIRM })).problems;

describe("the fixture", () => {
  test("reproduces the pinned production baseline: the plan finds no problem", async () => {
    const w = await world();
    expect(await problems(w)).toEqual([]);
  }, 120_000);
});

describe("the door", () => {
  test("rehearse does everything, reads back, rolls back with a result and writes nothing", async () => {
    const w = await world();
    const before = await dbSnapshot(w.t, allTables);
    await expect(apply(w, "rehearse")).rejects.toThrow(/SCRUM1083_REHEARSAL_ROLLED_BACK/);
    expect(await dbSnapshot(w.t, allTables)).toEqual(before);
  }, 120_000);

  test("apply reaches the closing figures and a second apply is ALREADY_APPLIED with zero writes", async () => {
    const w = await world();
    const first = await apply(w, "apply") as { alreadyApplied: boolean; readBack: { profitMinor: number; cashAndBanksMinor: number } };
    expect(first.alreadyApplied).toBe(false);
    expect(first.readBack.profitMinor).toBe(4_762_000);
    expect(first.readBack.cashAndBanksMinor).toBe(10_363_474);
    const after = await dbSnapshot(w.t, allTables);
    const second = await apply(w, "apply") as { alreadyApplied: boolean };
    expect(second.alreadyApplied).toBe(true);
    expect(await dbSnapshot(w.t, allTables)).toEqual(after);
  }, 180_000);
});

const T = SCRUM1083_DOOR_PRODUCTION;
const fx = (w: DoorWorld, production: string): string => w.ids.get(production) as string;
const unchangedAfterRefusal = async (w: DoorWorld, pattern: RegExp, mode: "rehearse" | "apply" = "apply") => {
  const before = await dbSnapshot(w.t, allTables);
  await expect(apply(w, mode)).rejects.toThrow(pattern);
  expect(await dbSnapshot(w.t, allTables)).toEqual(before);
};
const ledger = (w: DoorWorld, asOf: number) => w.t.run(async (ctx) => Object.fromEntries(await netByCode(ctx as never, w.orgId, asOf)));

describe("the closing figures", () => {
  test("every owner-approved closing balance holds at 30/11 and at the end of 1/12, and the run is one PAID run of seven payslips", async () => {
    const w = await world();
    await apply(w, "apply");
    const at30 = await ledger(w, SCRUM1083_PAID_AT);
    for (const pin of w.targets.closing.at30) expect(at30[pin.code] ?? 0, `closing 30/11 ${pin.code}`).toBe(pin.minor);
    const at01 = await ledger(w, T.firstOfDecemberEnd);
    for (const pin of w.targets.closing.at01) expect(at01[pin.code] ?? 0, `closing 1/12 ${pin.code}`).toBe(pin.minor);
    expect(at30["1100"]).toBe(-4_322_926);
    expect(at30["1910"]).toBe(1_649_223);
    expect(at30["2310"] ?? 0).toBe(0);
    const run = await w.t.run(async (ctx) => {
      const runs = (await ctx.db.query("payrollRuns").collect()).filter((r) => r.status === "PAID");
      const items = await ctx.db.query("payrollItems").collect();
      return { runs, items: items.filter((i) => i.runId === runs[0]?._id) };
    });
    expect(run.runs).toHaveLength(1);
    expect(run.runs[0]).toMatchObject({ status: "PAID", paidAt: SCRUM1083_PAID_AT, totalGrossMinor: 2_615_000, totalNetMinor: 2_140_000 });
    expect(run.items.map((i) => i.netMinor).sort((a, b) => a - b)).toEqual([75_000, 225_000, 250_000, 300_000, 300_000, 325_000, 665_000]);
  }, 180_000);

  test("every row the door wrote or patched carries the close date, never the wall clock", async () => {
    const w = await world();
    await apply(w, "apply");
    const stamps = await w.t.run(async (ctx) => ({
      advances: (await ctx.db.query("employeeAdvances").collect()).map((a) => [a.date, a.updatedAt]),
      recoveries: (await ctx.db.query("employeeAdvanceRecoveries").collect()).map((r) => r.recoveredAt),
      sales: (await ctx.db.query("sales").collect()).map((s) => s.commissionPaidAt).filter((x): x is number => x !== undefined),
      lines: (await ctx.db.query("dealCommissionLines").collect()).map((l) => l.paidAt).filter((x): x is number => x !== undefined),
      moves: (await ctx.db.query("partnerEquityTransactions").collect()).map((m) => m.occurredAt),
    }));
    expect(stamps.advances.flat().every((x) => x <= SCRUM1083_PAID_AT)).toBe(true);
    expect(stamps.recoveries.every((x) => x <= SCRUM1083_PAID_AT)).toBe(true);
    expect(stamps.sales.length + stamps.lines.length).toBeGreaterThan(0);
    expect([...stamps.sales, ...stamps.lines, ...stamps.moves].every((x) => x === SCRUM1083_PAID_AT)).toBe(true);
  }, 180_000);

  test("the untouched advances are byte-for-byte as they were, and recoveries exist for exactly the pinned advances", async () => {
    const w = await world();
    const untouched = () => w.t.run(async (ctx) => JSON.stringify(await Promise.all(T.untouchedAdvances.map((a) => ctx.db.get(fx(w, a.advanceId) as never)))));
    const before = await untouched();
    await apply(w, "apply");
    expect(await untouched()).toBe(before);
    const recovered = await w.t.run(async (ctx) => (await ctx.db.query("employeeAdvanceRecoveries").collect()).filter((r) => r.recoveredAt === SCRUM1083_PAID_AT).map((r) => String(r.advanceId)).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
    const pinned = [...T.payroll.payslips.flatMap((s) => s.recoveries.map((r) => fx(w, r.advanceId))), fx(w, T.directRecovery.advanceId)];
    // The new 150 advance is created inside the door and recovered in full on the same payslip.
    expect(recovered).toHaveLength(pinned.length + 1);
    for (const id of pinned) expect(recovered).toContain(id);
    for (const keep of T.untouchedAdvances) expect(recovered).not.toContain(fx(w, keep.advanceId));
  }, 180_000);

  test("1910 is created inside the door, 1900 is left as it was", async () => {
    const w = await world();
    const accounts = () => w.t.run(async (ctx) => (await ctx.db.query("chartOfAccounts").collect()).filter((a) => a.orgId === w.orgId));
    const before = await accounts();
    expect(before.some((a) => a.code === "1910")).toBe(false);
    await apply(w, "apply");
    const after = await accounts();
    expect(after.find((a) => a.code === "1910")).toMatchObject({ systemKey: "UNEXPLAINED_CLOSE_DIFFERENCE", active: true });
    expect(after.find((a) => a.code === "1900")).toEqual(before.find((a) => a.code === "1900"));
  }, 180_000);
});

describe("refusals", () => {
  test("the wrong confirmation, or an actor who is not the pinned owner, is refused with no writes", async () => {
    const w = await world();
    const before = await dbSnapshot(w.t, allTables);
    await expect(w.t.mutation(applyRef, { actorId: w.ownerId, confirm: "SCRUM-0000", mode: "apply" })).rejects.toThrow(/confirm/);
    await expect(w.t.mutation(applyRef, { actorId: w.users.baker, confirm: CONFIRM, mode: "apply" })).rejects.toThrow(/SCRUM-1083/);
    expect(await dbSnapshot(w.t, allTables)).toEqual(before);
  }, 120_000);

  const drifts: Array<[string, (w: DoorWorld) => Promise<void>]> = [
    ["the December period is not open", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.decPeriodId, { status: "CLOSED" }); })],
    ["a posted ledger balance moved", (w) => w.t.run(async (ctx) => {
      const cash = (await ctx.db.query("chartOfAccounts").collect()).find((a) => a.orgId === w.orgId && a.code === "1100")!;
      await incrementAccountSnapshot(ctx as never, { orgId: w.orgId, accountId: cash._id, currency: "JOD", periodId: w.novPeriodId, debitMinor: 1, creditMinor: 0 });
    })],
    ["the opening payable has been paid", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.payable.payableId, { amountPaid: 1 }); })],
    ["a partner already has a movement", (w) => w.t.run(async (ctx) => {
      await ctx.db.insert("partnerEquityTransactions", { orgId: w.orgId, partnerId: fx(w, T.partners[0].partnerId) as never, type: "DRAW", amountMinor: 1, currency: "JOD", occurredAt: 1, actorId: w.ownerId, createdAt: 1 });
    })],
    ["the November period ends at another instant", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.novPeriodId, { endDate: SCRUM1083_PAID_AT - 1 }); })],
    ["a November profit-and-loss balance moved", (w) => w.t.run(async (ctx) => {
      const sales = (await ctx.db.query("chartOfAccounts").collect()).find((a) => a.orgId === w.orgId && a.code === "4100")!;
      await incrementAccountSnapshot(ctx as never, { orgId: w.orgId, accountId: sales._id, currency: "JOD", periodId: w.novPeriodId, debitMinor: 1, creditMinor: 0 });
    })],
    ["account 1910 already carries a balance", (w) => w.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.query("chartOfAccounts").collect()).find((a) => a.orgId === w.orgId && a.code === "1900")!;
      void _id; void _creationTime;
      const id = await ctx.db.insert("chartOfAccounts", { ...row, code: "1910", systemKey: undefined });
      await incrementAccountSnapshot(ctx as never, { orgId: w.orgId, accountId: id, currency: "JOD", periodId: w.novPeriodId, debitMinor: 1, creditMinor: 0 });
    })],
    ["a partner opening balance changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(fx(w, T.partners[0].partnerId) as never, { openingBalanceMinor: T.partners[0].openingMinor + 1 }); })],
    ["the opening payable is no longer pending", (w) => w.t.run(async (ctx) => { await ctx.db.patch(w.payable.payableId, { status: "PAID" }); })],
    ["an eighteenth advance exists", (w) => w.t.run(async (ctx) => {
      await ctx.db.insert("employeeAdvances", { orgId: w.orgId, userId: w.ownerId, amountMinor: 1, recoveredMinor: 0, currency: "JOD", date: 1, status: "OUTSTANDING", createdBy: w.ownerId, createdAt: 1, updatedAt: 1 });
    })],
    ["the direct-repayment advance changed its amount", (w) => w.t.run(async (ctx) => { await ctx.db.patch(fx(w, T.directRecovery.advanceId) as never, { amountMinor: T.directRecovery.minor + 1 }); })],
    ["an untouched advance changed", (w) => w.t.run(async (ctx) => { await ctx.db.patch(fx(w, T.untouchedAdvances[0].advanceId) as never, { amountMinor: 1 }); })],
    ["the waived placeholder commission was already paid", (w) => w.t.run(async (ctx) => { await ctx.db.patch(fx(w, T.waivedSale.saleId) as never, { commissionPaidAt: 5 }); })],
    ["a cancelled November run is live again", (w) => w.t.run(async (ctx) => { await ctx.db.patch(fx(w, T.payroll.cancelledRunIds[0]) as never, { status: "DRAFT" }); })],
    ["a salary changed", (w) => w.t.run(async (ctx) => {
      const comp = (await ctx.db.query("employeeCompensation").collect())[0];
      await ctx.db.patch(comp._id, { monthlySalaryMinor: comp.monthlySalaryMinor + 1 });
    })],
    ["a pinned sale commission changed", (w) => w.t.run(async (ctx) => {
      const id = fx(w, T.payroll.payslips[0].sales[0].saleId);
      const sale = (await ctx.db.get(id as Id<"sales">))!;
      await ctx.db.patch(id as Id<"sales">, { commissionAmount: (sale.commissionAmount ?? 0) + 1 });
    })],
    ["the duplicate expense is not deleted", (w) => w.t.run(async (ctx) => { await ctx.db.patch(fx(w, T.expenses.duplicateId) as never, { isDeleted: false }); })],
    ["the December reversal journal changed its date", (w) => w.t.run(async (ctx) => {
      const journal = (await ctx.db.query("journalEntries").collect()).find((j) => j.journalNumber === T.expenses.reversalJournalNumber)!;
      await ctx.db.patch(journal._id, { accountingDate: journal.accountingDate + 1 });
    })],
  ];
  test.each(drifts)("baseline drift refused, plan reports it, nothing written: %s", async (_name, drift) => {
    const w = await world();
    await drift(w);
    expect((await problems(w)).length).toBeGreaterThan(0);
    await unchangedAfterRefusal(w, /SCRUM-1083/);
    await unchangedAfterRefusal(w, /SCRUM-1083/, "rehearse");
  }, 120_000);

  // One isolated drift per pinned-list comparison in scrum1083DoorPayroll: each must be named by its own problem line, refused, and write nothing.
  const refusedNamingOnly = async (w: DoorWorld, message: string) => {
    expect((await problems(w)).filter((p) => p.includes(message))).toHaveLength(1);
    await unchangedAfterRefusal(w, /SCRUM-1083/);
    await unchangedAfterRefusal(w, /SCRUM-1083/, "rehearse");
  };
  // The owed-commission comparisons run inside the door, after E1 (payRun R2), so the plan cannot see them: apply and rehearse refuse by name and the whole transaction rolls back.
  const refusedAtOwedCheck = async (w: DoorWorld, message: string) => {
    expect(await problems(w)).toEqual([]);
    await unchangedAfterRefusal(w, new RegExp(message));
    await unchangedAfterRefusal(w, new RegExp(message), "rehearse");
  };
  const cloneRow = async <TableName extends "sales" | "dealCommissionLines">(w: DoorWorld, table: TableName, production: string) => w.t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get(fx(w, production) as never))! as Record<string, unknown>;
    void _id; void _creationTime;
    await ctx.db.insert(table, row as never);
  });

  test("a November payroll run beyond the three pinned cancelled ones is refused with no writes", async () => {
    const w = await world();
    await w.t.run(async (ctx) => { await ctx.db.insert("payrollRuns", { orgId: w.orgId, periodYear: 2026, periodMonth: 11, currency: "JOD", status: "CANCELLED", totalGrossMinor: 0, totalNetMinor: 0, createdAt: 1, updatedAt: 1 }); });
    await refusedNamingOnly(w, "the November payroll runs are not exactly the three cancelled ones");
  }, 120_000);

  test("a pinned November payroll run that is no longer CANCELLED is refused with no writes", async () => {
    const w = await world();
    await w.t.run(async (ctx) => { await ctx.db.patch(fx(w, T.payroll.cancelledRunIds[0]) as never, { status: "PAID" }); });
    await refusedNamingOnly(w, "the November payroll runs are not exactly the three cancelled ones");
  }, 120_000);

  test("an extra owed sale commission beyond the pinned ones is refused with no writes", async () => {
    const w = await world();
    await cloneRow(w, "sales", T.payroll.payslips[0].sales[0].saleId);
    await refusedAtOwedCheck(w, "the owed sale commissions are not exactly the pinned ones");
  }, 120_000);

  test("an extra owed commission line beyond the pinned ones is refused with no writes", async () => {
    const w = await world();
    await cloneRow(w, "dealCommissionLines", T.payroll.payslips.flatMap((s) => s.lines)[0].lineId);
    await refusedAtOwedCheck(w, "the owed commission lines are not exactly the pinned ones");
  }, 120_000);

  test("T17: a 1910 code clash rolls back everything; a missing MISCELLANEOUS_INCOME refuses", async () => {
    const clash = await world();
    await clash.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.query("chartOfAccounts").collect()).find((a) => a.orgId === clash.orgId && a.code === "1900")!;
      void _id; void _creationTime;
      await ctx.db.insert("chartOfAccounts", { ...row, code: "1910", systemKey: undefined });
    });
    await unchangedAfterRefusal(clash, /./);
    const missing = await world();
    await missing.t.run(async (ctx) => {
      const row = (await ctx.db.query("chartOfAccounts").collect()).find((a) => a.orgId === missing.orgId && a.systemKey === "MISCELLANEOUS_INCOME")!;
      await ctx.db.patch(row._id, { active: false });
    });
    await unchangedAfterRefusal(missing, /MISCELLANEOUS_INCOME/);
  }, 120_000);
});

describe("the payroll guard (T10)", () => {
  test("a commission-line accrual that is not POSTED, with every pin still matching, is stopped by the explicit guard", async () => {
    const w = await world();
    const lineId = fx(w, "s57s3w2by0t6vvetg6y404jby98jk0n9");
    await w.t.run(async (ctx) => {
      const event = (await ctx.db.query("accountingEvents").withIndex("by_org_idempotency", (q) => q.eq("orgId", w.orgId).eq("idempotencyKey", `commission_line_accrued_${lineId}`)).first())!;
      await ctx.db.patch(event._id, { status: "FAILED" });
    });
    expect(await problems(w)).toEqual([]);
    await unchangedAfterRefusal(w, /commission line behind it has not posted|is blocked/);
  }, 120_000);
});

describe("the reconciliations (T11-T14)", () => {
  test("T11: commission payable reconciles at the close date with the waived and paid commissions all stamped at it", async () => {
    const w = await world();
    await apply(w, "apply");
    const at = await w.asOwner.query(api.accountingReports.commissionPayableReconciliation, { orgId: w.orgId, toDate: SCRUM1083_PAID_AT });
    expect(at).toMatchObject({ isReconciled: true });
    expect(at.byCurrency.JOD?.glBalanceMinor).toBe(at.byCurrency.JOD?.subledgerBalanceMinor);
  }, 180_000);

  test("T12: advances and partner capital tie as of now, with every advance and recovery dated at or before the close date", async () => {
    const w = await world();
    await apply(w, "apply");
    expect(await w.asOwner.query(api.accountingReports.employeeAdvancesReconciliation, { orgId: w.orgId })).toMatchObject({ isReconciled: true });
    expect(await w.asOwner.query(api.accountingReports.partnerCapitalReconciliation, { orgId: w.orgId })).toMatchObject({ isReconciled: true });
  }, 180_000);

  test("T13: supplier payables (on production's custom account 2500) tie at 30/11 and 1/12 at 20,486.350; the day before the increase they tie at the old 18,986.350, never at the new figure", async () => {
    const w = await world();
    await apply(w, "apply");
    for (const toDate of [SCRUM1083_PAID_AT, T.firstOfDecemberEnd]) {
      const result = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId, toDate });
      expect(result).toMatchObject({ status: "AVAILABLE", isReconciled: true });
      expect(result.byCurrency.JOD).toMatchObject({ glBalanceMinor: 20_486_350, subledgerBalanceMinor: 20_486_350 });
    }
    // The increase is dated 30/11: the day before it, both sides hold the old figure (an old date is read as it was, not as the stored row now stands).
    const before = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId, toDate: SCRUM1083_PAID_AT - 86_400_000 });
    expect(before).toMatchObject({ status: "AVAILABLE", isReconciled: true });
    expect(before.byCurrency.JOD).toMatchObject({ glBalanceMinor: 18_986_350, subledgerBalanceMinor: 18_986_350 });
  }, 180_000);

  test("T14: a 1,500.000 partial payment posts Dr 2500 and the reconciliation still ties; a payment above the remaining 20,486.350 is refused", async () => {
    const w = await world();
    await apply(w, "apply");
    const payable = String(w.payable.payableId);
    const pay = (amount: number, key: string) => w.asOwner.mutation(api.sourcingPayables.recordPartialPayment, { orgId: w.orgId, payableId: w.payable.payableId, amount, paymentMethod: "CASH", idempotencyKey: key });
    const before = (await ledger(w, Number.MAX_SAFE_INTEGER))["2500"];
    await pay(1_500, "t14-a");
    const after = (await ledger(w, Number.MAX_SAFE_INTEGER))["2500"];
    expect(after - before).toBe(1_500_000);
    expect(await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId })).toMatchObject({ isReconciled: true });
    const snapshot = await dbSnapshot(w.t, allTables);
    await expect(pay(19_000, "t14-b")).rejects.toThrow(/./);
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
    void payable;
  }, 180_000);
});

describe("the partner registry (T18/T19)", () => {
  test("only the five registered movements exist after the door, and the public profit-distribution door still refuses", async () => {
    const w = await world();
    await apply(w, "apply");
    const moves = await w.t.run(async (ctx) => (await ctx.db.query("partnerEquityTransactions").collect()).length);
    expect(moves).toBe(5);
    await expect(w.asOwner.mutation(api.partnerEquity.recordEquityMovement, {
      orgId: w.orgId, partnerId: fx(w, T.partners[0].partnerId) as never, type: "PROFIT_DISTRIBUTION", amountMinor: 1_000, idempotencyKey: "pd-after-door",
    })).rejects.toThrow(/Profit distribution is not available during the pilot/);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("partnerEquityTransactions").collect()).length)).toBe(5);
  }, 180_000);
});
