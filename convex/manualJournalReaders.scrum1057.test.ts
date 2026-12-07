/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 PR 2; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 2, ADR D5: every ledger-versus-sub-ledger reader names the amount manual journals put on its control account
 * (`manualMinor`) and judges only what is left (`residualMinor` = gl - sub - manual). `discrepancyMinor` keeps its meaning.
 * A manual journal is proven by its accounting event (MANUAL_JOURNAL_POSTED, or the JOURNAL_REVERSAL of one), or, for a legacy
 * journal, by category MANUAL with no event. The free-text source type alone proves nothing.
 *
 * Journals are posted through the real doors (create by one finance user, approve by another). Legacy rows and the defects
 * that no door can make are seeded with t.run. The organization has opening history so the opening-difference label can appear.
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  computeCommissionPayableReconciliation, computeCustomerDepositsReconciliation, computeEmployeeAdvancesReconciliation,
  computePartnerCapitalReconciliation, computePrepaidExpensesReconciliation, computeSubledgerReconciliation,
  computeSupplierPayablesReconciliation, computeSupplierReceivablesReconciliation, computeSupplierRecoverablesReconciliation,
  computeVehicleInventoryReconciliation,
} from "./accountingReports";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import type { QueryCtx } from "./_generated/server";

vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const CUTOFF_BETWEEN = Date.UTC(YEAR, 0, 12);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);
const LATER_DATE = Date.UTC(YEAR, 0, 20);
const MANUAL = 5_000;
const DEFECT = 3_000;

type Side = "DEBIT" | "CREDIT";
type Out = Record<string, unknown> & { status?: string; unavailableReason?: string; isReconciled: boolean; byCurrency: Record<string, { discrepancyMinor: number; manualMinor?: number; residualMinor?: number; isReconciled: boolean }>; unexplainedOpeningDifference?: { currencies: string[] } | null };
type World = Awaited<ReturnType<typeof world>>;

type Adapter = {
  name: string; key: string; side: Side; read: (ctx: QueryCtx, orgId: Id<"organizations">, toDate?: number) => Promise<unknown>;
  /** The reader refuses a cutoff earlier than now (so no cutoff-between scenario). */
  nowOnly?: boolean;
  /** The reader refuses every journal of an unknown source family. */
  refusesUnknownFamily?: boolean;
  labels?: boolean;
  /** Seeds one defect no manual journal explains: [glMinor, subMinor] in the reader's normal sign. */
  seedDefect: (w: World, control: Id<"chartOfAccounts">, counter: Id<"chartOfAccounts">) => Promise<[number, number]>;
};

let counter = 0;
const nextKey = () => `k1057r_${(counter += 1)}`;

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  // The supplier statement readers also need the cost-price permission.
  await w.t.run(async (ctx) => { for (const role of await ctx.db.query("roles").collect()) await ctx.db.patch(role._id, { permissions: [...new Set([...role.permissions, "view:cost_price"])] }); });
  // An account no reader treats as a control account.
  const counterAccount = accounts.find((a) => a.systemKey === "MISCELLANEOUS_INCOME")!;
  // Opening history through the real door (non-control accounts, so no allocation is needed): the opening-difference label is possible.
  const fixedAssets = accounts.find((a) => a.systemKey === "CASH_ON_HAND")!;
  const retained = accounts.find((a) => a.systemKey === "RETAINED_EARNINGS")!;
  await w.asOwner.mutation(api.accountingCutover.postOpeningBalanceDirect, {
    orgId: w.orgId, expectedCurrency: "JOD", asOfDate: Date.UTC(YEAR, 0, 1),
    lines: [{ accountId: fixedAssets._id, debitMinor: 1_000, creditMinor: 0 }, { accountId: retained._id, debitMinor: 0, creditMinor: 1_000 }],
  });
  const headerId = (await w.t.run((ctx) => ctx.db.query("openingBalanceDrafts").collect()))[0]._id;
  return { ...w, accounts, counterAccount, headerId };
}

const control = (w: World, key: string) => w.accounts.find((a) => a.systemKey === key)!._id;

/** Posts (poster) and approves (reviewer) one manual journal of `amount` on `accountId` in the reader's normal direction. */
async function postManual(w: World, accountId: Id<"chartOfAccounts">, side: Side, date = JOURNAL_DATE, amount = MANUAL) {
  const [onControl, onCounter] = side === "DEBIT" ? [{ debitMinor: amount, creditMinor: 0 }, { debitMinor: 0, creditMinor: amount }] : [{ debitMinor: 0, creditMinor: amount }, { debitMinor: amount, creditMinor: 0 }];
  const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: date,
    lines: [{ accountId, ...onControl, description: "control" }, { accountId: w.counterAccount._id, ...onCounter, description: "counter" }],
  });
  const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
  return journalId;
}

async function reverseManual(w: World, journalId: Id<"journalEntries">, date = REVERSAL_DATE) {
  const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
    orgId: w.orgId, journalEntryId: journalId, reversalDate: date, reason: "Posted to the wrong account", idempotencyKey: nextKey(),
  });
  await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
}

/** A journal written straight to the tables (legacy manual rows, system journals, tampered provenance). */
async function seedJournal(w: World, over: {
  accountId: Id<"chartOfAccounts">; side: Side; amount: number; date?: number; category: "SYSTEM" | "MANUAL"; sourceType: string; sourceId?: string;
  eventType?: string; orgId?: Id<"organizations">;
}) {
  const orgId = over.orgId ?? w.orgId;
  const date = over.date ?? JOURNAL_DATE;
  return w.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect()).find((p) => p.startDate <= date && date <= p.endDate);
    const eventId = over.eventType ? await ctx.db.insert("accountingEvents", {
      orgId, eventType: over.eventType, sourceType: over.sourceType, sourceId: over.sourceId ?? "x", eventVersion: 1, idempotencyKey: `seed_${nextKey()}`,
      occurredAt: date, accountingDate: date, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
    }) : undefined;
    const journalId = await ctx.db.insert("journalEntries", {
      orgId, accountingEventId: eventId, periodId: period?._id, journalNumber: `SEED-${nextKey()}`, accountingDate: date, sourceType: over.sourceType, sourceId: over.sourceId ?? String(w.posterId),
      category: over.category, memo: "seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    });
    if (eventId) await ctx.db.patch(eventId, { journalEntryId: journalId });
    const [onControl, onCounter] = over.side === "DEBIT" ? [[over.amount, 0], [0, over.amount]] : [[0, over.amount], [over.amount, 0]];
    for (const [i, [accountId, [debitMinor, creditMinor]]] of ([[over.accountId, onControl], [w.counterAccount._id, onCounter]] as const).entries()) {
      await ctx.db.insert("journalLines", { orgId, journalEntryId: journalId, lineNumber: i + 1, accountId, debitMinor, creditMinor, currency: "JOD", scale: 3, accountingDate: date });
      if (period && orgId === w.orgId) await incrementAccountSnapshot(ctx, { orgId, accountId, currency: "JOD", periodId: period._id, debitMinor, creditMinor });
    }
    return journalId;
  });
}

/** The R5 legacy backfill, run to its end for the organization. */
async function backfill(w: World) {
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const out: { isDone: boolean; continueCursor: string } = await w.t.mutation(internal.manualJournalMarkBackfill.runPage, { orgId: w.orgId, cursor });
    if (out.isDone) return;
    cursor = out.continueCursor;
  }
  throw new Error("the backfill did not finish");
}

const systemDefect: Adapter["seedDefect"] = async (w, accountId) => {
  await seedJournal(w, { accountId, side: sideOf(accountId, w), amount: DEFECT, category: "SYSTEM", sourceType: "systemFixture" });
  return [DEFECT, 0];
};
const sideOf = (accountId: Id<"chartOfAccounts">, w: World): Side => (w.accounts.find((a) => a._id === accountId)!.normalBalance === "CREDIT" ? "CREDIT" : "DEBIT");

const ADAPTERS: Adapter[] = [
  { name: "AR customers and financiers", key: "ACCOUNTS_RECEIVABLE_CUSTOMERS", side: "DEBIT", read: (c, o, d) => computeSubledgerReconciliation(c, o, d), seedDefect: systemDefect },
  { name: "vehicle inventory", key: "VEHICLE_INVENTORY", side: "DEBIT", read: (c, o, d) => computeVehicleInventoryReconciliation(c, o, d), seedDefect: systemDefect },
  { name: "prepaid expenses", key: "PREPAID_EXPENSES", side: "DEBIT", read: (c, o, d) => computePrepaidExpensesReconciliation(c, o, d), seedDefect: systemDefect },
  { name: "commission payable", key: "COMMISSION_PAYABLE", side: "CREDIT", read: (c, o, d) => computeCommissionPayableReconciliation(c, o, d), seedDefect: systemDefect },
  { name: "customer deposits", key: "CUSTOMER_DEPOSITS_LIABILITY", side: "CREDIT", read: (c, o, d) => computeCustomerDepositsReconciliation(c, o, d), labels: true, seedDefect: systemDefect },
  { name: "supplier payables", key: "ACCOUNTS_PAYABLE_SUPPLIERS", side: "CREDIT", read: (c, o, d) => computeSupplierPayablesReconciliation(c, o, d), labels: true, seedDefect: systemDefect },
  { name: "partner capital", key: "PARTNER_CAPITAL", side: "CREDIT", read: (c, o, d) => computePartnerCapitalReconciliation(c, o, d), nowOnly: true, labels: true, seedDefect: systemDefect },
  { name: "supplier receivables", key: "RECEIVABLE_FROM_SUPPLIERS", side: "DEBIT", read: (c, o, d) => computeSupplierReceivablesReconciliation(c, o, d), nowOnly: true, seedDefect: systemDefect },
  {
    name: "employee advances", key: "EMPLOYEE_ADVANCES", side: "DEBIT", read: (c, o, d) => computeEmployeeAdvancesReconciliation(c, o, d), nowOnly: true, refusesUnknownFamily: true, labels: true,
    seedDefect: async (w) => {
      await w.t.run((ctx) => ctx.db.insert("employeeAdvances", {
        orgId: w.orgId, userId: w.posterId, amountMinor: DEFECT, recoveredMinor: 0, currency: "JOD", date: Date.UTC(YEAR, 0, 2), status: "OUTSTANDING", createdAt: Date.UTC(YEAR, 0, 2), updatedAt: Date.UTC(YEAR, 0, 2),
      }));
      return [0, DEFECT];
    },
  },
  {
    name: "supplier recoverables", key: "RECEIVABLE_FROM_SUPPLIERS", side: "DEBIT", read: (c, o, d) => computeSupplierRecoverablesReconciliation(c, o, d), nowOnly: true, refusesUnknownFamily: true, labels: true,
    seedDefect: async (w) => {
      await w.t.run((ctx) => ctx.db.insert("supplierCostRecoveries", {
        orgId: w.orgId, origin: "OPENING", openingBalanceDraftId: w.headerId, openingRowKey: "row-1", title: "Claim", purpose: "CLAIM", sourcedFromName: "Supplier",
        amountDueMinor: DEFECT, amountRecoveredMinor: 0, currency: "JOD", receiptSeq: 0, status: "OPEN", createdBy: w.posterId, createdAt: Date.UTC(YEAR, 0, 2), updatedAt: Date.UTC(YEAR, 0, 2),
      }));
      return [0, DEFECT];
    },
  },
];

const read = async (w: World, a: Adapter, toDate?: number) => w.t.run((ctx) => a.read(ctx as unknown as QueryCtx, w.orgId, toDate)) as Promise<Out>;
const jod = (out: Out) => out.byCurrency.JOD;

describe.each(ADAPTERS)("SCRUM-1057 D5 reader: $name", (a) => {
  test("a system defect and no manual journal reads as today: nothing manual, the whole difference is the residual", async () => {
    const w = await world(`a_${a.key}_${a.name}`);
    const [gl, sub] = await a.seedDefect(w, control(w, a.key), w.counterAccount._id);
    const out = await read(w, a);
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(jod(out)).toMatchObject({ discrepancyMinor: gl - sub, manualMinor: 0, residualMinor: gl - sub, isReconciled: false });
    expect(out.isReconciled).toBe(false);
    if (a.labels) expect(out.unexplainedOpeningDifference?.currencies).toEqual(["JOD"]);
  });

  test("a manual journal on the control account is named and leaves nothing unexplained", async () => {
    const w = await world(`b_${a.key}_${a.name}`);
    await postManual(w, control(w, a.key), a.side);
    const out = await read(w, a);
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(jod(out)).toMatchObject({ discrepancyMinor: MANUAL, manualMinor: MANUAL, residualMinor: 0, isReconciled: true });
    expect(out.isReconciled).toBe(true);
    expect(out.unexplainedOpeningDifference ?? null).toBeNull();
  });

  test("a manual journal next to a real defect leaves exactly the defect as the residual, with today's label", async () => {
    const w = await world(`c_${a.key}_${a.name}`);
    const [gl, sub] = await a.seedDefect(w, control(w, a.key), w.counterAccount._id);
    await postManual(w, control(w, a.key), a.side);
    const out = await read(w, a);
    expect(jod(out)).toMatchObject({ discrepancyMinor: gl - sub + MANUAL, manualMinor: MANUAL, residualMinor: gl - sub, isReconciled: false });
    expect(out.isReconciled).toBe(false);
    if (a.labels) expect(out.unexplainedOpeningDifference?.currencies).toEqual(["JOD"]);
  });

  test("a manual journal and its approved reversal both before the cutoff net to zero manual", async () => {
    const w = await world(`d1_${a.key}_${a.name}`);
    const journalId = await postManual(w, control(w, a.key), a.side);
    await reverseManual(w, journalId);
    const out = await read(w, a);
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(jod(out)).toMatchObject({ discrepancyMinor: 0, manualMinor: 0, residualMinor: 0, isReconciled: true });
  });

  test("a journal before the cutoff and its mirror after it: manual is the journal's amount (an as-of-now reader refuses the earlier cutoff instead)", async () => {
    const w = await world(`d2_${a.key}_${a.name}`);
    const journalId = await postManual(w, control(w, a.key), a.side);
    await reverseManual(w, journalId);
    const out = await read(w, a, CUTOFF_BETWEEN);
    if (a.nowOnly) {
      // It never nets a manual amount over a cutoff it cannot honour.
      expect(out.unavailableReason).toBe("AS_OF_DATE_UNSUPPORTED");
      expect(Object.values(out.byCurrency ?? {}).every((c) => (c.manualMinor ?? 0) === 0)).toBe(true);
      return;
    }
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(jod(out)).toMatchObject({ discrepancyMinor: MANUAL, manualMinor: MANUAL, residualMinor: 0, isReconciled: true });
  });

  // Part 3a: a legacy journal has no mark until the R5 backfill runs. Before it, nothing is netted (fails closed).
  test("a legacy manual journal (category MANUAL, source manual, user id as source, no event) is not netted until the backfill marks it", async () => {
    const w = await world(`e_${a.key}_${a.name}`);
    await seedJournal(w, { accountId: control(w, a.key), side: a.side, amount: MANUAL, category: "MANUAL", sourceType: "manual" });
    const before = await read(w, a);
    if (a.refusesUnknownFamily) expect(before).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "SOURCE_FAMILY_UNSUPPORTED" });
    else expect(jod(before)).toMatchObject({ discrepancyMinor: MANUAL, manualMinor: 0, residualMinor: MANUAL, isReconciled: false });
    await backfill(w);
    const out = await read(w, a);
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(jod(out)).toMatchObject({ discrepancyMinor: MANUAL, manualMinor: MANUAL, residualMinor: 0, isReconciled: true });
  });

  test("a journal with source type manual whose event is another type is not netted and keeps today's behaviour", async () => {
    const w = await world(`f1_${a.key}_${a.name}`);
    await seedJournal(w, { accountId: control(w, a.key), side: a.side, amount: MANUAL, category: "SYSTEM", sourceType: "manual", eventType: "EXPENSE_POSTED" });
    const out = await read(w, a);
    if (a.refusesUnknownFamily) {
      expect(out).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "SOURCE_FAMILY_UNSUPPORTED" });
    } else {
      expect(jod(out)).toMatchObject({ discrepancyMinor: MANUAL, manualMinor: 0, residualMinor: MANUAL, isReconciled: false });
    }
  });

  test("a system journal on the control account is never netted as manual", async () => {
    const w = await world(`f2_${a.key}_${a.name}`);
    await seedJournal(w, { accountId: control(w, a.key), side: a.side, amount: MANUAL, category: "SYSTEM", sourceType: "systemFixture" });
    await postManual(w, control(w, a.key), a.side, JOURNAL_DATE, 700);
    const out = await read(w, a);
    if (a.refusesUnknownFamily) expect(out).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "SOURCE_FAMILY_UNSUPPORTED" });
    else expect(jod(out)).toMatchObject({ discrepancyMinor: MANUAL + 700, manualMinor: 700, residualMinor: MANUAL, isReconciled: false });
  });

  test("a manual journal of another organization is never counted", async () => {
    const w = await world(`g_${a.key}_${a.name}`);
    const other = await w.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
    await seedJournal(w, { orgId: other, accountId: control(w, a.key), side: a.side, amount: MANUAL, category: "MANUAL", sourceType: "manual" });
    const out = await read(w, a);
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(Object.values(out.byCurrency).every((c) => (c.manualMinor ?? 0) === 0)).toBe(true);
    expect(out.isReconciled).toBe(true);
  });
});

describe("SCRUM-1057 D5: supplier payables names a manual journal dated after the cutoff as later activity", () => {
  const payables = ADAPTERS.find((a) => a.key === "ACCOUNTS_PAYABLE_SUPPLIERS")!;

  test("a proven manual journal after the cutoff is not post-cutoff activity and is not counted at the cutoff", async () => {
    const w = await world("later1");
    await postManual(w, control(w, payables.key), payables.side, LATER_DATE);
    const out = await read(w, payables, CUTOFF_BETWEEN);
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(out.unavailableReason).toBeUndefined();
    expect(Object.values(out.byCurrency).every((c) => (c.manualMinor ?? 0) === 0)).toBe(true);
    expect(out.isReconciled).toBe(true);
  });

  test("a legacy manual journal after the cutoff refuses until the backfill marks it, then is named like any manual journal", async () => {
    const w = await world("later2");
    await seedJournal(w, { accountId: control(w, payables.key), side: payables.side, amount: MANUAL, date: LATER_DATE, category: "MANUAL", sourceType: "manual" });
    expect(await read(w, payables, CUTOFF_BETWEEN)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "POST_CUTOFF_ACTIVITY" });
    await backfill(w);
    expect(await read(w, payables, CUTOFF_BETWEEN)).toMatchObject({ status: "AVAILABLE" });
  });

  test("a system journal after the cutoff still refuses as post-cutoff activity", async () => {
    const w = await world("later3");
    await seedJournal(w, { accountId: control(w, payables.key), side: payables.side, amount: MANUAL, date: LATER_DATE, category: "SYSTEM", sourceType: "systemFixture" });
    expect(await read(w, payables, CUTOFF_BETWEEN)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "POST_CUTOFF_ACTIVITY" });
  });

  test("a journal with source type manual but another event type after the cutoff still refuses", async () => {
    const w = await world("later4");
    await seedJournal(w, { accountId: control(w, payables.key), side: payables.side, amount: MANUAL, date: LATER_DATE, category: "SYSTEM", sourceType: "manual", eventType: "EXPENSE_POSTED" });
    expect(await read(w, payables, CUTOFF_BETWEEN)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "POST_CUTOFF_ACTIVITY" });
  });
});

describe("SCRUM-1057 D5: supplier receivables names a manual journal dated after the cutoff", () => {
  const receivables = ADAPTERS.find((a) => a.name === "supplier receivables")!;
  const FUTURE = () => Date.now() + 3_600_000;

  test("a proven manual journal dated after the cutoff is not ACTIVITY_AFTER_CUTOFF", async () => {
    const w = await world("srLater1");
    await postManual(w, control(w, receivables.key), receivables.side, FUTURE());
    const out = await read(w, receivables);
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(Object.values(out.byCurrency).every((c) => (c.manualMinor ?? 0) === 0)).toBe(true);
  });

  test("a system journal dated after the cutoff still refuses", async () => {
    const w = await world("srLater2");
    await seedJournal(w, { accountId: control(w, receivables.key), side: receivables.side, amount: MANUAL, date: FUTURE(), category: "SYSTEM", sourceType: "systemFixture" });
    expect(await read(w, receivables)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "ACTIVITY_AFTER_CUTOFF" });
  });

  // Part 3a (re-bound): this pinned OVER_LIMIT past 150 manual events. There is no such bound now: the verdict is the same
  // with any number of manual journals, one indexed probe per sub-ledger account.
  test("later system activity next to more than 150 manual journals still refuses with ACTIVITY_AFTER_CUTOFF", async () => {
    const w = await world("srLater3");
    await seedJournal(w, { accountId: control(w, receivables.key), side: receivables.side, amount: MANUAL, date: FUTURE(), category: "SYSTEM", sourceType: "systemFixture" });
    await w.t.run(async (ctx) => {
      for (let i = 0; i <= 150; i += 1) {
        await ctx.db.insert("accountingEvents", {
          orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: `bulk${i}`, eventVersion: 1, idempotencyKey: `bulk_${i}`,
          occurredAt: JOURNAL_DATE, accountingDate: JOURNAL_DATE, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
        });
      }
    });
    expect(await read(w, receivables)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "ACTIVITY_AFTER_CUTOFF" });
  });
});

// Part 3a R3: the supplier-receivables class coverage refuses a custom ASSET account that carries GL evidence yet is not compared.
// An account that ONLY manual journals ever touched (every line marked, every snapshot row `manualOnly`) is not such evidence.
describe("SCRUM-1057 3a R3: manual-only activity on a custom asset account does not block the supplier-receivables comparison", () => {
  const receivables = ADAPTERS.find((a) => a.name === "supplier receivables")!;
  const customAsset = (w: World) => w.t.run((ctx) => ctx.db.insert("chartOfAccounts", {
    orgId: w.orgId, code: "1997", name: "Custom asset", type: "ASSET", normalBalance: "DEBIT",
    isControlAccount: false, allowManualPosting: true, active: true, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const BLOCKED = { status: "UNAVAILABLE", unavailableReason: "OPENING_SOURCE_UNAVAILABLE" };

  test("a manual journal alone on the custom asset account is excused", async () => {
    const w = await world("r3a");
    const asset = await customAsset(w);
    await postManual(w, asset, "DEBIT");
    expect(await read(w, receivables)).toMatchObject({ status: "AVAILABLE" });
  });

  test("control: a system journal on the same account still refuses", async () => {
    const w = await world("r3b");
    const asset = await customAsset(w);
    await seedJournal(w, { accountId: asset, side: "DEBIT", amount: MANUAL, category: "SYSTEM", sourceType: "systemFixture" });
    expect(await read(w, receivables)).toMatchObject(BLOCKED);
  });

  test("a manual journal next to a system journal on the account still refuses", async () => {
    const w = await world("r3c");
    const asset = await customAsset(w);
    await postManual(w, asset, "DEBIT");
    await seedJournal(w, { accountId: asset, side: "DEBIT", amount: 700, category: "SYSTEM", sourceType: "systemFixture" });
    expect(await read(w, receivables)).toMatchObject(BLOCKED);
  });

  test("a system journal that came BEFORE the manual journal still refuses (the row stops being manual-only)", async () => {
    const w = await world("r3d");
    const asset = await customAsset(w);
    await seedJournal(w, { accountId: asset, side: "DEBIT", amount: 700, category: "SYSTEM", sourceType: "systemFixture" });
    await postManual(w, asset, "DEBIT");
    expect(await read(w, receivables)).toMatchObject(BLOCKED);
  });

  test("a legacy manual journal refuses before the backfill and, by design, after it (its snapshot row is never manual-only)", async () => {
    const w = await world("r3e");
    const asset = await customAsset(w);
    await seedJournal(w, { accountId: asset, side: "DEBIT", amount: MANUAL, category: "MANUAL", sourceType: "manual" });
    expect(await read(w, receivables)).toMatchObject(BLOCKED);
    await backfill(w);
    expect(await read(w, receivables)).toMatchObject(BLOCKED);
  });
});

describe("SCRUM-1057 D5: a pending draft on a control account keeps today's behaviour", () => {
  test("a pending manual draft on the payables control still makes the reader unavailable", async () => {
    const w = await world("pending");
    const payables = control(w, "ACCOUNTS_PAYABLE_SUPPLIERS");
    await w.asPoster.mutation(api.financialAudit.createManualJournal, {
      orgId: w.orgId, memo: "Pending", idempotencyKey: nextKey(), accountingDate: JOURNAL_DATE,
      lines: [{ accountId: payables, debitMinor: 0, creditMinor: 900, description: "p" }, { accountId: w.counterAccount._id, debitMinor: 900, creditMinor: 0, description: "c" }],
    });
    const out = (await w.t.run((ctx) => computeSupplierPayablesReconciliation(ctx as unknown as QueryCtx, w.orgId, undefined))) as Out;
    expect(out).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "PENDING_POSTINGS" });
  });
});

describe("SCRUM-1057 D5: the readers that validate their output do not fail with the new fields", () => {
  test.each([
    ["employeeAdvancesReconciliation", "EMPLOYEE_ADVANCES", "DEBIT"],
    ["supplierRecoverablesReconciliation", "RECEIVABLE_FROM_SUPPLIERS", "DEBIT"],
    ["partnerCapitalReconciliation", "PARTNER_CAPITAL", "CREDIT"],
    ["supplierReceivablesReconciliation", "RECEIVABLE_FROM_SUPPLIERS", "DEBIT"],
  ] as const)("%s returns manualMinor and residualMinor through its public query", async (query, key, side) => {
    const w = await world(`pub_${query}`);
    await postManual(w, control(w, key), side);
    const out = (await w.asPoster.query(api.accountingReports[query], { orgId: w.orgId })) as Out;
    expect(out.unavailableReason ?? "AVAILABLE").toBe("AVAILABLE");
    expect(out.byCurrency.JOD).toMatchObject({ manualMinor: MANUAL, residualMinor: 0, isReconciled: true });
  });
});
