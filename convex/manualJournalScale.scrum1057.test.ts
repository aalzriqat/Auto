/**
 * NON-PILOT-CERTIFYING: opens the manual-journal doors by mocking the pilot switch off (SCRUM-1057 part 3a; the switch stays on in the shipped build).
 *
 * SCRUM-1057 part 3a, R2 and R4:
 *   R2  the readers do not stop at a number of manual journals (part 2 gave up past 150 events / 300 journals / 100 lines each),
 *       and the later-activity probe is one indexed read per account that asks for a line WITHOUT the mark.
 *   R4  the close warning reads one marked line first and only then the control sets.
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { seedManualJournal } from "../test-utils/manualJournalDirectSeed";
import { manualControlMovementWarnings } from "./accounting/manualJournalAmounts";
import { laterActivityVerdict } from "./accounting/manualJournalReaderBridge";

const sets = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./accounting/manualJournalControlSets", async (importOriginal) => {
  const real = await importOriginal<typeof import("./accounting/manualJournalControlSets")>();
  return { ...real, warningControlAccounts: (...args: Parameters<typeof real.warningControlAccounts>) => { sets.calls += 1; return real.warningControlAccounts(...args); } };
});
vi.mock("./utils/pilotSwitches", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils/pilotSwitches")>()), MANUAL_JOURNALS_PILOT_DISABLED: false }));

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const DATE = Date.UTC(YEAR, 0, 10);
const CUTOFF = Date.UTC(YEAR, 0, 12);
const LATER = Date.UTC(YEAR, 0, 20);
const AMOUNT = 5_000;

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asOwner.query(api.chartOfAccounts.list, { orgId: w.orgId, activeOnly: true });
  const id = (key: string) => accounts.find((a) => a.systemKey === key)!._id;
  await w.t.run((ctx) => ctx.db.delete(w.legacyDraftId));
  return { ...w, id, payables: id("ACCOUNTS_PAYABLE_SUPPLIERS"), misc: id("MISCELLANEOUS_INCOME") };
}
type World = Awaited<ReturnType<typeof world>>;

const payablesCredit = (w: World, date: number) => seedManualJournal(w, [{ accountId: w.payables, side: "CREDIT" }, { accountId: w.misc, side: "DEBIT" }], date);

/** One journal line written straight to the tables, marked or not, on `accountId`. */
function insertLine(w: World, accountId: Id<"chartOfAccounts">, date: number, marked: boolean) {
  return w.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, periodId: period._id, journalNumber: `SC-${date}-${marked}`, accountingDate: date, sourceType: "scaleFixture", sourceId: `${date}${marked}`,
      category: "SYSTEM", memo: "seeded", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    });
    await ctx.db.insert("journalLines", {
      orgId: w.orgId, journalEntryId: journalId, lineNumber: 1, accountId, debitMinor: 0, creditMinor: AMOUNT, currency: "JOD", scale: 3, accountingDate: date,
      ...(marked ? { manualJournal: true as const } : {}),
    });
  });
}

describe("SCRUM-1057 3a R2: no count of manual journals makes a reader unavailable", () => {
  test("151 manual journals (past part 2's 150-event bound) are named in full and nothing is left unexplained", async () => {
    const w = await world("scaleA");
    for (let i = 0; i < 151; i += 1) await payablesCredit(w, DATE);
    const out = await w.asOwner.query(api.accountingReports.supplierPayablesReconciliation, { orgId: w.orgId });
    expect(out).toMatchObject({ status: "AVAILABLE" });
    expect(out.byCurrency.JOD).toMatchObject({ glBalanceMinor: 151 * AMOUNT, manualMinor: 151 * AMOUNT, residualMinor: 0, isReconciled: true });
    const checked = await w.asOwner.query(api.accountingPeriods.closeChecklist, { orgId: w.orgId, periodId: w.period._id });
    expect(checked.warnings.filter((text) => text.startsWith("Manual journals moved"))).toHaveLength(1);
  });
});

describe("SCRUM-1057 3a R2: the later-activity probe asks for a line WITHOUT the mark", () => {
  const verdict = (w: World, accountIds: Id<"chartOfAccounts">[], subledger: Id<"chartOfAccounts">[] = accountIds) => w.t.run((ctx) => laterActivityVerdict(ctx as never, {
    orgId: w.orgId, accountsWithLaterLines: accountIds, subledgerAccounts: new Set(subledger), cutoff: CUTOFF,
  }));

  test("later lines that are all marked are OK", async () => {
    const w = await world("laterA");
    await payablesCredit(w, LATER);
    expect(await verdict(w, [w.payables])).toBe("OK");
  });

  test("one later unmarked line among marked ones is ACTIVITY_AFTER_CUTOFF (the index matches a missing field as undefined)", async () => {
    const w = await world("laterB");
    await payablesCredit(w, LATER);
    await insertLine(w, w.payables, LATER, false);
    expect(await verdict(w, [w.payables])).toBe("ACTIVITY_AFTER_CUTOFF");
  });

  test("an unmarked line dated on or before the cutoff is not later activity", async () => {
    const w = await world("laterC");
    await insertLine(w, w.payables, CUTOFF, false);
    expect(await verdict(w, [w.payables])).toBe("OK");
  });

  test("an account that is not a sub-ledger account is not probed", async () => {
    const w = await world("laterD");
    await insertLine(w, w.payables, LATER, false);
    expect(await verdict(w, [w.payables], [])).toBe("OK");
  });

  test("an unmarked line of another account does not count", async () => {
    const w = await world("laterE");
    await insertLine(w, w.misc, LATER, false);
    await payablesCredit(w, LATER);
    expect(await verdict(w, [w.payables])).toBe("OK");
  });
});

describe("SCRUM-1057 3a R4: the close warning reads one marked line before the control sets", () => {
  const warn = (w: World, from: number, to: number) => w.t.run((ctx) => manualControlMovementWarnings(ctx as never, w.orgId, { startDate: from, endDate: to }));

  test("a period with no marked line returns no warning and never reads the control sets", async () => {
    const w = await world("warnA");
    await payablesCredit(w, DATE);
    sets.calls = 0;
    expect(await warn(w, DATE + 1, DATE + 5)).toEqual([]);
    expect(sets.calls).toBe(0);
  });

  test("a period with a marked line reads the control sets once", async () => {
    const w = await world("warnB");
    await payablesCredit(w, DATE);
    sets.calls = 0;
    expect(await warn(w, DATE, DATE)).toHaveLength(1);
    expect(sets.calls).toBe(1);
  });

  test("an unmarked line in the period does not start the read", async () => {
    const w = await world("warnC");
    await insertLine(w, w.payables, DATE, false);
    sets.calls = 0;
    expect(await warn(w, DATE, DATE)).toEqual([]);
    expect(sets.calls).toBe(0);
  });
});
