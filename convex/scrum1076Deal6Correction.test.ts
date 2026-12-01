import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import {
  allTables, applyDated, AMOUNT, DEC_01, linesOf, net6, NOV_19, NOV_24, NOV_30, nz6, planDated, seedDeal6, wrappedDated, type World6,
} from "../test-utils/scrum1076Fixture";
import type { Id } from "./_generated/dataModel";
import { applyCorrection } from "./scrum987CancelledDealReversal";
import { assertReversalAllowed } from "./utils/financeDealCosts/custodyLedger";
import { reverseAccountingEvent } from "./accounting/reversals";
import { SYSTEM_KEYS } from "./utils/defaultChart";
import { SCRUM1076_REASON } from "./utils/scrum1076Targets";
/**
 * SCRUM-1076 (1 of 2) — cancelled deal 6: fee voided, then issuance reversed, both dated 30 Nov 2026 and run on 1 Dec.
 * Every apply runs through the production-builder harness unless the test says otherwise. Refusals are in the sibling file.
 */
const MODULES = {
  ...import.meta.glob("./**/*.*s"),
  "./__scrum1076WrappedHarness.ts": () => import("../test-utils/scrum1076WrappedHarness"),
};
const seed = (suffix: string) => seedDeal6(MODULES, suffix);
type Row = Record<string, unknown>;
const EXP = SYSTEM_KEYS.FINANCE_COMPANY_COMMISSION_EXPENSE;
const CLEARING = SYSTEM_KEYS.DEAL_CUSTODY_CLEARING;
const CASH = SYSTEM_KEYS.CASH_ON_HAND;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOV_24));
});
afterEach(() => {
  vi.useRealTimers();
});

const snapshotNets = (w: World6, periodId: Id<"accountingPeriods">) => w.t.run(async (ctx) => {
  const keyByAccount = new Map<string, string>();
  for (const a of await ctx.db.query("chartOfAccounts").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()) if (a.systemKey) keyByAccount.set(a._id, a.systemKey);
  const totals: Record<string, number> = {};
  for (const s of await ctx.db.query("accountBalanceSnapshots").withIndex("by_org_period", (q) => q.eq("orgId", w.orgId).eq("periodId", periodId)).collect()) {
    const key = keyByAccount.get(s.accountId);
    if (key) totals[key] = (totals[key] ?? 0) + s.runningDebitMinor - s.runningCreditMinor;
  }
  return totals;
});

describe("the dated correction", () => {
  test("both reversals are POSTED in November at 2026-11-30, the originals REVERSED, October untouched (M2, M5)", async () => {
    const w = await seed("happy");
    const octBefore = await net6(w, w.octPeriodId);
    const octSnapBefore = await snapshotNets(w, w.octPeriodId);
    // Precondition: the books carry the wrong money (cash out, cost in), all in November on 19 Nov.
    expect([nz6(await net6(w), EXP), nz6(await net6(w), CASH), nz6(await net6(w), CLEARING)]).toEqual([AMOUNT, -AMOUNT, 0]);

    const result = await wrappedDated(w);
    expect(result.alreadyApplied).toBe(false);
    expect(Date.now()).toBe(DEC_01);

    // Originals plus reversals net to nothing; the reversals alone are exactly cash back and expense gone.
    const all = await net6(w);
    expect([nz6(all, EXP), nz6(all, CASH), nz6(all, CLEARING)]).toEqual([0, 0, 0]);
    const lines = await linesOf(w);
    const reversalLines = lines.filter((l) => l.reversalOf !== undefined);
    expect(reversalLines).toHaveLength(4);
    const sum = (key: string) => reversalLines.filter((l) => l.key === key).reduce((s, l) => s + l.debit - l.credit, 0);
    expect([sum(EXP), sum(CASH), sum(CLEARING)]).toEqual([-AMOUNT, AMOUNT, 0]);
    expect(reversalLines.every((l) => l.entryDate === NOV_30 && l.lineDate === NOV_30 && l.periodId === w.novPeriodId && l.status === "POSTED")).toBe(true);
    // Originals keep 19 Nov and are REVERSED.
    const originals = lines.filter((l) => l.reversalOf === undefined);
    expect(originals.every((l) => l.entryDate === NOV_19 && l.status === "REVERSED")).toBe(true);
    // October (CLOSED) is byte-identical, lines and snapshots.
    expect(await net6(w, w.octPeriodId)).toEqual(octBefore);
    expect(await snapshotNets(w, w.octPeriodId)).toEqual(octSnapBefore);
    // November's running snapshot nets to zero for all three accounts.
    const novSnap = await snapshotNets(w, w.novPeriodId);
    expect([nz6(novSnap, EXP), nz6(novSnap, CASH), nz6(novSnap, CLEARING)]).toEqual([0, 0, 0]);

    const events = await w.t.run((ctx) => ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect());
    const reversals = events.filter((e) => e.eventType === "JOURNAL_REVERSAL");
    expect(reversals).toHaveLength(2);
    expect(reversals.every((e) => e.status === "POSTED" && e.accountingDate === NOV_30 && e.createdAt === DEC_01)).toBe(true);
    expect(events.filter((e) => e.eventType === "CUSTODY_FEE_PAID" || e.eventType === "CUSTODY_CASH_ISSUED").every((e) => e.status === "REVERSED")).toBe(true);
    expect(events.filter((e) => e.eventType === "CUSTODY_PAYABLE_RECLASSIFIED")).toEqual([]);
    expect(await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect())).toEqual([]);
  });

  test("rows: fee voided, custody RECONCILED with issued 0 and one REVERSAL dated 30 Nov, economics and sign-off untouched, one audit row", async () => {
    const w = await seed("rows");
    const t = w.target;
    const before = await w.t.run(async (ctx) => ({
      app: await ctx.db.get(t.applicationId as Id<"financeApplications">),
      custody: (await ctx.db.get(t.custodyId as Id<"financeDealCustody">))!,
    }));
    await wrappedDated(w);
    await w.t.run(async (ctx) => {
      const fee = (await ctx.db.get(t.feeId as Id<"financeDealFees">))!;
      expect(fee.voidedAt).toBe(DEC_01);
      expect(fee.voidedBy).toBe(w.actorId);
      expect(fee.voidReason).toContain(SCRUM1076_REASON);
      expect(fee.custodyPosted).toBeUndefined();
      const custody = (await ctx.db.get(t.custodyId as Id<"financeDealCustody">))!;
      expect([custody.status, custody.reconciledAt, custody.reconciledBy, custody.reconciliationNotes]).toEqual([
        before.custody.status, before.custody.reconciledAt, before.custody.reconciledBy, before.custody.reconciliationNotes,
      ]);
      expect([custody.issuedMinor, custody.returnedMinor, custody.reimbursedMinor]).toEqual([0, 0, 0]);
      expect(await ctx.db.get(t.applicationId as Id<"financeApplications">)).toEqual(before.app);
      const log = await ctx.db.query("financeDealCustodyEntries").withIndex("by_custody", (q) => q.eq("custodyId", custody._id)).collect();
      expect(log).toHaveLength(2);
      expect(log.find((e) => e.kind === "REVERSAL")).toMatchObject({
        reversesEntryId: t.entryId, amountMinor: AMOUNT, note: SCRUM1076_REASON, occurredAt: NOV_30, recordedAt: DEC_01, recordedBy: w.actorId,
      });
      const audit = (await ctx.db.query("adminAuditLog").collect()).filter((a) => a.action === "SCRUM-1076_CANCELLED_DEAL_REVERSAL");
      expect(audit).toHaveLength(1);
      const reverseAudit = (await ctx.db.query("financialAuditLog").collect()).filter((a) => a.actionType === "REVERSE_EVENT");
      expect(reverseAudit).toHaveLength(2);
      expect(reverseAudit.every((a) => a.description.includes(SCRUM1076_REASON))).toBe(true);
    });
  });

  test("M1: only the allow-listed tables change, and the fee row changes only in its void fields", async () => {
    const w = await seed("allow");
    const before = await dbSnapshot(w.t, allTables);
    await wrappedDated(w);
    const after = await dbSnapshot(w.t, allTables);
    const changed = allTables.filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name])).sort((a, b) => a.localeCompare(b));
    const ALLOWED = [
      "accountBalanceSnapshots", "accountingEvents", "adminAuditLog", "financeDealCustody", "financeDealCustodyEntries",
      "financeDealFees", "financialAuditLog", "journalEntries", "journalLines",
    ];
    expect(changed.filter((name) => !ALLOWED.includes(name))).toEqual([]);
    expect(changed).toEqual(expect.arrayContaining(ALLOWED));
    const feesBefore = before.financeDealFees as Row[];
    const feesAfter = after.financeDealFees as Row[];
    const feeBefore = feesBefore.find((f) => f._id === w.target.feeId)!;
    const feeAfter = feesAfter.find((f) => f._id === w.target.feeId)!;
    const keys = new Set([...Object.keys(feeBefore), ...Object.keys(feeAfter)]);
    const differing = [...keys].filter((k) => JSON.stringify(feeBefore[k]) !== JSON.stringify(feeAfter[k])).sort((a, b) => a.localeCompare(b));
    expect(differing).toEqual(["custodyPosted", "updatedAt", "voidReason", "voidedAt", "voidedBy"].sort((a, b) => a.localeCompare(b)));
    // Every other fee row and every other custody row is byte-identical.
    expect(feesAfter.filter((f) => f._id !== w.target.feeId)).toEqual(feesBefore.filter((f) => f._id !== w.target.feeId));
    expect(after.financeApplications).toEqual(before.financeApplications);
    expect(after.chartOfAccounts).toEqual(before.chartOfAccounts);
  });

  test("the production triggers fire on the harness path and on t.run alike: reversal lines are report-eligible", async () => {
    const wrapped = await seed("trgw");
    await wrappedDated(wrapped);
    const plain = await seed("trgp");
    await applyDated(plain);
    for (const w of [wrapped, plain]) {
      const rows = await w.t.run(async (ctx) => (await ctx.db.query("journalLines").collect()).filter((l) => l.orgId === w.orgId));
      expect(rows.length).toBe(8);
      expect(rows.every((l) => l.reportPosted === true)).toBe(true);
    }
  });

  test("a second run is alreadyApplied and writes nothing", async () => {
    const w = await seed("again");
    await wrappedDated(w);
    const snapshot = await dbSnapshot(w.t, allTables);
    const again = await wrappedDated(w);
    expect(again.alreadyApplied).toBe(true);
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });

  test("rehearse performs every write and rolls them all back", async () => {
    const w = await seed("rehearse");
    const snapshot = await dbSnapshot(w.t, allTables);
    await expect(wrappedDated(w, "rehearse")).rejects.toThrow(/REHEARSAL/);
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });

  test("M4: the dated path equals the undated 987 path on an identical deal when the clock is the accounting date", async () => {
    const dated = await seed("equiv");
    vi.setSystemTime(new Date(NOV_24)); // the first seed left the clock on 1 Dec; both worlds must be built from the same instant
    const undated = await seed("equiv");
    vi.setSystemTime(new Date(NOV_30));
    await dated.t.run((ctx) => applyCorrection(ctx, {
      orgId: dated.orgId as string, actorId: dated.actorId, targets: [dated.target], reason: SCRUM1076_REASON, now: Date.now(),
      expectedUtcMonth: "2026-11", dated: dated.policy,
    }));
    await undated.t.run((ctx) => applyCorrection(ctx, {
      orgId: undated.orgId as string, actorId: undated.actorId, targets: [undated.target], reason: SCRUM1076_REASON, now: Date.now(),
      expectedUtcMonth: "2026-11",
    }));
    const a = await dbSnapshot(dated.t, allTables);
    const b = await dbSnapshot(undated.t, allTables);
    // Only the audit label differs: the dated door names the ticket it belongs to.
    // _creationTime is a process-wide monotonic stamp in convex-test, so two worlds seeded one after the other differ in it.
    // Ids come from a process-wide counter too ("<digits><table>"), so they are renumbered to "#<table>" on both sides.
    const plain = (rows: unknown[], relabel = false) =>
      JSON.stringify((rows as Row[]).map((r) => ({ ...r, _creationTime: null, ...(relabel ? { action: null } : {}) }))).replace(/\d{4,}(?=[A-Za-z])/g, "#");
    expect(plain(a.adminAuditLog, true)).toEqual(plain(b.adminAuditLog, true));
    // Snapshot rows are spread over random shards, so they are compared as per-account-and-period totals.
    const totals = (rows: unknown[]) => {
      const sums = new Map<string, [number, number]>();
      for (const r of rows as Row[]) {
        const key = `${String(r.accountId)}|${String(r.periodId)}`;
        const [d, c] = sums.get(key) ?? [0, 0];
        sums.set(key, [d + Number(r.runningDebitMinor), c + Number(r.runningCreditMinor)]);
      }
      return [...sums.values()].map(([d, c]) => `${d}:${c}`).sort((a, b) => a.localeCompare(b));
    };
    expect(totals(a.accountBalanceSnapshots)).toEqual(totals(b.accountBalanceSnapshots));
    for (const name of allTables.filter((n) => n !== "adminAuditLog" && n !== "accountBalanceSnapshots")) expect(plain(a[name])).toEqual(plain(b[name]));
  });
});

describe("reversal of the correction (L2)", () => {
  test("the custody layer refuses to reverse the REVERSAL entry", async () => {
    const w = await seed("rev2c");
    await wrappedDated(w);
    const reversal = await w.t.run(async (ctx) =>
      (await ctx.db.query("financeDealCustodyEntries").withIndex("by_custody", (q) => q.eq("custodyId", w.target.custodyId as Id<"financeDealCustody">)).collect()).find((e) => e.kind === "REVERSAL")!);
    await expect(w.t.run((ctx) => assertReversalAllowed(ctx, w.orgId, reversal.custodyId, reversal._id, AMOUNT))).rejects.toThrow(/cannot itself be reversed/);
  });

  // OBSERVED 2026-12-01 (L2, recorded, not wished away): the generic engine does NOT refuse to reverse a JOURNAL_REVERSAL
  // event; only the custody layer does. The generic door is internal + MANAGE_FINANCE, so this is a known, disclosed effect:
  // an operator could re-post the wrong money. If the engine ever starts refusing, this test fails and the ADR line goes.
  test("the generic engine DOES reverse a JOURNAL_REVERSAL event (recorded known effect): the wrong cash and cost return", async () => {
    const w = await seed("rev2g");
    await wrappedDated(w);
    const reversalEvent = await w.t.run(async (ctx) =>
      (await ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()).find((e) => e.eventType === "JOURNAL_REVERSAL")!);
    const outcome = await w.t.run((ctx) => reverseAccountingEvent(ctx, {
      orgId: w.orgId, originalEventId: reversalEvent._id, reversalDate: NOV_30, reason: "undo the correction", actorId: w.actorId, idempotencyKey: "undo-the-correction",
    }));
    expect(outcome.alreadyReversed).toBe(false);
    const all = await net6(w);
    expect([nz6(all, EXP), nz6(all, CASH), nz6(all, CLEARING)]).not.toEqual([0, 0, 0]);
  });
});

describe("the plan is readable by the owner (L1)", () => {
  test("it prints pinned ids, both journals with accounts, amounts and date, the period and balances before and after", async () => {
    const w = await seed("plan");
    const { describeDatedPlan } = await import("./utils/scrum1076Report");
    const report = await w.t.run((ctx) => describeDatedPlan(ctx, { orgId: w.orgId as string, targets: [w.target], dated: w.policy, now: Date.now() }));
    expect(report.state).toBe("READY");
    expect(report.period).toMatchObject({ fiscalYear: 2026, periodNumber: 11, status: "OPEN", startMs: w.policy.period.startMs, endMs: w.policy.period.endMs });
    expect(report.accountingDate).toBe("2026-11-30");
    expect(report.targets[0]).toMatchObject({ label: "D-000006", dealNumber: 6, amountMinor: AMOUNT, cashNoCostCloseoutPresent: false });
    expect(report.targets[0].journals).toEqual([
      { step: 1, what: "void the execution fee", lines: [
        { account: "1250", debitMinor: AMOUNT, creditMinor: 0 }, { account: "6860", debitMinor: 0, creditMinor: AMOUNT } ], date: "2026-11-30" },
      { step: 2, what: "reverse the custody issuance", lines: [
        { account: "1100", debitMinor: AMOUNT, creditMinor: 0 }, { account: "1250", debitMinor: 0, creditMinor: AMOUNT } ], date: "2026-11-30" },
    ]);
    expect(report.balances.before).toEqual({ "1100": -AMOUNT, "1250": 0, "6860": AMOUNT });
    expect(report.balances.after).toEqual({ "1100": 0, "1250": 0, "6860": 0 });
    expect(report.problems).toEqual([]);
  });

  test("a plan never writes", async () => {
    const w = await seed("planro");
    const snapshot = await dbSnapshot(w.t, allTables);
    const plan = await planDated(w);
    expect(plan.kind).toBe("READY");
    expect(await dbSnapshot(w.t, allTables)).toEqual(snapshot);
  });
});
