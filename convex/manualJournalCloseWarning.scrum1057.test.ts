/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 PR 2; the switch stays on in the shipped build).
 *
 * SCRUM-1057 PR 2, ADR D5: the close checklist names manual movement on a control account inside the period with one warning
 * per account family and currency, even when the reconciliation leaves nothing unexplained, and whether or not any reader is
 * available. Close matches acknowledged warnings by exact string, so the warning must be acknowledged to close.
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING, manualJournalMovementWarning } from "./utils/closeWarnings";
import { MANUAL_WARNING_LINE_LIMIT, manualControlMovementWarnings } from "./accounting/manualJournalAmounts";

const exhausted = vi.hoisted(() => ({ on: false }));
vi.mock("./accounting/manualJournalAmounts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./accounting/manualJournalAmounts")>();
  const { ReadHeadroomExhausted: Exhausted } = await import("./accounting/accountSnapshots");
  return { ...real, manualControlMovementWarnings: (...args: Parameters<typeof real.manualControlMovementWarnings>) => exhausted.on ? Promise.reject(new Exhausted()) : real.manualControlMovementWarnings(...args) };
});
vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const REVERSAL_DATE = Date.UTC(YEAR, 0, 15);
const MANUAL = 5_000;
const PAYABLES_WARNING = manualJournalMovementWarning("supplier payables", "JOD", "5.000");

let counter = 0;
const nextKey = () => `k1057c_${(counter += 1)}`;

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  const counterAccount = accounts.find((a) => a.systemKey === "MISCELLANEOUS_INCOME")!;
  return { ...w, accounts, counterAccount };
}
type World = Awaited<ReturnType<typeof world>>;
const control = (w: World, key: string) => w.accounts.find((a) => a.systemKey === key)!._id;

async function postManual(w: World, accountId: Id<"chartOfAccounts">, side: "DEBIT" | "CREDIT", date = JOURNAL_DATE) {
  const [onControl, onCounter] = side === "DEBIT" ? [{ debitMinor: MANUAL, creditMinor: 0 }, { debitMinor: 0, creditMinor: MANUAL }] : [{ debitMinor: 0, creditMinor: MANUAL }, { debitMinor: MANUAL, creditMinor: 0 }];
  const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", idempotencyKey: nextKey(), accountingDate: date,
    lines: [{ accountId, ...onControl, description: "control" }, { accountId: w.counterAccount._id, ...onCounter, description: "counter" }],
  });
  return (await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).journalId;
}

async function reverseManual(w: World, journalId: Id<"journalEntries">) {
  const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
    orgId: w.orgId, journalEntryId: journalId, reversalDate: REVERSAL_DATE, reason: "Posted to the wrong account", idempotencyKey: nextKey(),
  });
  await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
}

const checklist = (w: World) => w.asOwner.query(api.accountingPeriods.closeChecklist, { orgId: w.orgId, periodId: w.period._id });

describe("SCRUM-1057 D5: the close checklist names manual movement on a control account", () => {
  test("a manual journal on supplier payables is named with its amount and currency, and nothing is left unexplained", async () => {
    const w = await world("closeA");
    await postManual(w, control(w, "ACCOUNTS_PAYABLE_SUPPLIERS"), "CREDIT");
    const out = await checklist(w);
    expect(out.warnings).toContain(PAYABLES_WARNING);
    // The same ledger movement leaves the payables reconciliation with no residual: the warning does not depend on it.
    const recon = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId });
    expect(recon.isReconciled).toBe(true);
  });

  test("a journal and its reversal inside the period net to nothing, so no warning", async () => {
    const w = await world("closeB");
    const journalId = await postManual(w, control(w, "ACCOUNTS_PAYABLE_SUPPLIERS"), "CREDIT");
    await reverseManual(w, journalId);
    const out = await checklist(w);
    expect(out.warnings.filter((text) => text.startsWith("Manual journals moved"))).toEqual([]);
  });

  test("an organization with no manual journal gets no such warning", async () => {
    const w = await world("closeC");
    const out = await checklist(w);
    expect(out.warnings.filter((text) => text.startsWith("Manual journals moved"))).toEqual([]);
  });

  test("a manual journal on an account that is no control account is not named", async () => {
    const w = await world("closeD");
    await postManual(w, w.counterAccount._id, "CREDIT");
    const out = await checklist(w);
    expect(out.warnings.filter((text) => text.startsWith("Manual journals moved"))).toEqual([]);
  });

  test("close refuses without acknowledging the warning and succeeds with it", async () => {
    const w = await world("closeE");
    // The fixture's legacy pending draft would block the close; this test is about the warning, not that blocker.
    await w.t.run((ctx) => ctx.db.delete(w.legacyDraftId));
    await postManual(w, control(w, "ACCOUNTS_PAYABLE_SUPPLIERS"), "CREDIT");
    const { warnings, blockers, canClose } = (await checklist(w));
    expect({ canClose, blockers }).toEqual({ canClose: true, blockers: [] });
    const others = warnings.filter((text) => text !== PAYABLES_WARNING);
    await expect(w.asOwner.mutation(api.accountingPeriods.close, { orgId: w.orgId, periodId: w.period._id, acknowledgedWarnings: others }))
      .rejects.toThrow(/acknowledge every warning/);
    await w.asOwner.mutation(api.accountingPeriods.close, { orgId: w.orgId, periodId: w.period._id, acknowledgedWarnings: warnings });
    const closed = await w.t.run((ctx) => ctx.db.get(w.period._id));
    expect(closed?.status).toBe("CLOSED");
  });

  test("the warning is raised even when the opening-family readers are unavailable", async () => {
    const w = await world("closeF");
    // A journal of an unknown source family on each of the three opening-family controls: each reader refuses it.
    await w.t.run(async (ctx) => {
      for (const key of ["EMPLOYEE_ADVANCES", "RECEIVABLE_FROM_SUPPLIERS", "PARTNER_CAPITAL"]) {
        const accountId = w.accounts.find((a) => a.systemKey === key)!._id;
        const journalId = await ctx.db.insert("journalEntries", {
          orgId: w.orgId, periodId: w.period._id, journalNumber: `SEED-${key}`, accountingDate: JOURNAL_DATE, sourceType: "unknownFamily", sourceId: key,
          category: "SYSTEM", memo: "seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
        });
        await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: 1, accountId, debitMinor: 100, creditMinor: 0, currency: "JOD", scale: 3, accountingDate: JOURNAL_DATE });
      }
    });
    await postManual(w, control(w, "ACCOUNTS_PAYABLE_SUPPLIERS"), "CREDIT");
    const advances = await w.asOwner.query(api.accountingReports.employeeAdvancesReconciliation, { orgId: w.orgId });
    expect(advances.status).toBe("UNAVAILABLE");
    const out = await checklist(w);
    expect(out.warnings).toContain(PAYABLES_WARNING);
  });

  // Part 3a: the bound is no longer a count of manual events (150) but the marked control lines of ONE period (2000); a fresh
  // organization with more manual journals than the old bound is read in full (see the readers suite).
  test("more marked control lines in the period than can be read gives the fixed over-limit warning instead of silence", async () => {
    const w = await world("closeG");
    await w.t.run(async (ctx) => {
      const journalId = await ctx.db.insert("journalEntries", {
        orgId: w.orgId, periodId: w.period._id, journalNumber: "SEED-BULK", accountingDate: JOURNAL_DATE, sourceType: "manual", sourceId: "bulk",
        category: "MANUAL", memo: "seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
      });
      for (let i = 0; i <= MANUAL_WARNING_LINE_LIMIT; i += 1) {
        await ctx.db.insert("journalLines", {
          orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId: control(w, "ACCOUNTS_PAYABLE_SUPPLIERS"),
          debitMinor: 0, creditMinor: 1, currency: "JOD", scale: 3, accountingDate: JOURNAL_DATE, manualJournal: true,
        });
      }
    });
    const out = await checklist(w);
    expect(out.warnings).toContain(MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING);
  });

  test("a period with no marked line gives no warning", async () => {
    const w = await world("closeI");
    const out = await w.t.run((ctx) => manualControlMovementWarnings(ctx as never, w.orgId, { startDate: JOURNAL_DATE - 1, endDate: JOURNAL_DATE + 1 }));
    expect(out).toEqual([]);
  });

  // Seat 1 F1: a duplicate system-key account is a state `resolveSystemAccount` tolerates; the close must not start throwing on it.
  for (const key of ["ACCOUNTS_RECEIVABLE_CUSTOMERS", "PREPAID_EXPENSES"] as const) {
    test(`a duplicate ${key} account and no manual journal gives the checklist it had before, without throwing`, async () => {
      const w = await world(`dup${key}`);
      const before = await checklist(w);
      await w.t.run(async (ctx) => {
        const original = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", w.orgId).eq("systemKey", key)).first();
        if (!original) throw new Error("the system account is missing");
        const { _id, _creationTime, ...copy } = original;
        await ctx.db.insert("chartOfAccounts", { ...copy, code: `${copy.code}9` });
      });
      const after = await checklist(w);
      expect({ warnings: after.warnings, blockers: after.blockers }).toEqual({ warnings: before.warnings, blockers: before.blockers });
    });
  }

  test("a manual journal on one of two accounts sharing a system key is named", async () => {
    const w = await world("dupNamed");
    const duplicate = await w.t.run(async (ctx) => {
      const original = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", w.orgId).eq("systemKey", "PREPAID_EXPENSES")).first();
      if (!original) throw new Error("the system account is missing");
      const { _id, _creationTime, ...copy } = original;
      return ctx.db.insert("chartOfAccounts", { ...copy, code: `${copy.code}9` });
    });
    await postManual(w, duplicate, "DEBIT");
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("prepaid expenses", "JOD", "5.000"));
  });

  // The transaction's own read budget running out inside the helper is the platform behaviour `verifyOpeningRead` exists for
  // (the R15f suite drives it for the other opening reads); convex-test cannot exhaust it here, so the helper is made to throw it.
  test("a read budget that runs out while reading manual journals gives the fixed warning, never an error or silence", async () => {
    const w = await world("closeH");
    exhausted.on = true;
    try {
      const out = await checklist(w);
      expect(out.warnings).toContain(MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING);
    } finally {
      exhausted.on = false;
    }
  });
});
