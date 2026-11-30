// @vitest-environment node
/**
 * SCRUM-1057 PR 2, round 1 (both reviewer seats), ADR D5: a manual journal is never silently absorbed. The readers subtract the
 * manual amount over every control account they compare, which includes accounts the opening DECLARED (custom payable,
 * recoverable, capital and commission accounts), so the close warning must name movement on those too. Run through the real
 * close checklist (`accountingPeriods.closeChecklist`). Manual journals are written straight to the tables with the same
 * provenance the door writes (a MANUAL_JOURNAL_POSTED event that points back at the journal): the manual-journal pilot switch is
 * on in the shipped build, and some shapes (several currencies, two lines on one account) are ones the door cannot produce.
 * Evidence boundary: convex-test only (no Convex runtime limits, no OCC).
 */
import { describe, expect, test as vitestTest } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { settleScheduledOnly, withFrozenScheduler } from "../test-utils/outboxWork";
import { supplierIdFor } from "../test-utils/supplierFixture";
import { incrementAccountSnapshot } from "./accounting/accountSnapshots";
import { MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING, manualJournalMovementWarning } from "./utils/closeWarnings";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const YEAR = new Date().getUTCFullYear();
const JOURNAL_DATE = Date.UTC(YEAR, 0, 10);
const MANUAL = 5_000;
const MOVED = "Manual journals moved";

/** The opening door schedules work; a frozen scheduler lets `settleScheduledOnly` drain it and keeps it from running behind the test. */
const test = (name: string, body: () => Promise<void>) => vitestTest(name, () => withFrozenScheduler(body));

let counter = 0;
const nextKey = () => `k1057f_${(counter += 1)}`;

async function world(tag: string) {
  await import("./accountingOutbox");
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asOwner.query(api.chartOfAccounts.list, { orgId: w.orgId, activeOnly: true });
  const bySystemKey = (key: string) => accounts.find((a) => a.systemKey === key)!;
  const create = (code: string, name: string, type: "ASSET" | "LIABILITY" | "EQUITY", normalBalance: "DEBIT" | "CREDIT") =>
    w.asOwner.mutation(api.chartOfAccounts.create, { orgId: w.orgId, code, name, type, normalBalance, currencyRestriction: "JOD", isControlAccount: true, allowManualPosting: false });
  const customAsset = await create("1998", "Synthetic declared recoverable control", "ASSET", "DEBIT");
  const customEquity = await create("3998", "Synthetic explicit capital", "EQUITY", "CREDIT");
  const customLiability = await create("1999", "Synthetic declared payable control", "LIABILITY", "CREDIT");
  const customCommission = await create("2998", "Synthetic declared commission control", "LIABILITY", "CREDIT");
  const customPool = await create("2997", "Synthetic custom deposit pool", "LIABILITY", "CREDIT");
  const partner = await w.asOwner.mutation(api.partnerEquity.add, { orgId: w.orgId, partnerName: "Synthetic A", idempotencyKey: nextKey() });
  const supplierId = await supplierIdFor(w.t, w.orgId, "Synthetic supplier");
  await settleScheduledOnly(w.t, w.orgId);
  await w.asOwner.mutation(api.accountingCutover.postOpeningBalanceDirect, {
    orgId: w.orgId, expectedCurrency: "JOD", asOfDate: Date.UTC(YEAR, 0, 1),
    lines: [
      { accountId: customAsset, debitMinor: 20_000, creditMinor: 0 },
      { accountId: bySystemKey("CASH_ON_HAND")._id, debitMinor: 80_000, creditMinor: 0 },
      { accountId: customPool, debitMinor: 0, creditMinor: 5_000 },
      { accountId: customEquity, debitMinor: 0, creditMinor: 30_000 },
      { accountId: customLiability, debitMinor: 0, creditMinor: 30_000 },
      { accountId: customCommission, debitMinor: 0, creditMinor: 10_000 },
      { accountId: bySystemKey("CUSTOMER_DEPOSITS_LIABILITY")._id, debitMinor: 0, creditMinor: 15_000 },
    ],
    allocations: [
      { kind: "SUPPLIER_RECOVERABLE" as const, rowKey: "rec-custom", accountId: customAsset, amountMinor: 20_000, counterpartyName: "Synthetic supplier", supplierId, title: "Synthetic custom-control claim", purpose: "CLAIM" as const },
      { kind: "PARTNER_CAPITAL" as const, rowKey: "cap-b", accountId: customEquity, partnerId: partner, amountMinor: 30_000 },
      { kind: "OTHER_PAYABLE" as const, rowKey: "pay-custom", accountId: customLiability, amountMinor: 30_000, counterpartyName: "Synthetic creditor", title: "Synthetic custom-control obligation" },
      { kind: "EMPLOYEE_COMMISSION" as const, rowKey: "commission-custom", accountId: customCommission, userId: w.posterId, amountMinor: 10_000 },
      { kind: "UNALLOCATED_LIABILITY" as const, rowKey: "pool", accountId: bySystemKey("CUSTOMER_DEPOSITS_LIABILITY")._id, amountMinor: 15_000, purpose: "CUSTOMER_DEPOSIT" as const, title: "Synthetic deposit pool" },
      { kind: "UNALLOCATED_LIABILITY" as const, rowKey: "pool-custom", accountId: customPool, amountMinor: 5_000, purpose: "CUSTOMER_DEPOSIT" as const, title: "Synthetic custom-account deposit pool" },
    ],
  });
  // The fixture's legacy pending draft would block nothing here, but it is no part of these scenarios.
  await w.t.run((ctx) => ctx.db.delete(w.legacyDraftId));
  const miscellaneous = bySystemKey("MISCELLANEOUS_INCOME")._id;
  return { ...w, accounts, bySystemKey, customPool, customAsset, customEquity, customLiability, customCommission, miscellaneous };
}
type World = Awaited<ReturnType<typeof world>>;
type Leg = { accountId: Id<"chartOfAccounts">; side: "DEBIT" | "CREDIT"; amount?: number; currency?: string };

/** A manual journal with the provenance the door writes: its event points at it and it points at the event. */
async function seedManual(w: World, legs: Leg[], date = JOURNAL_DATE) {
  return w.t.run(async (ctx) => {
    const period = (await ctx.db.query("accountingPeriods").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())[0];
    const eventId = await ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED", sourceType: "manual", sourceId: nextKey(), eventVersion: 1, idempotencyKey: `seed_${nextKey()}`,
      occurredAt: date, accountingDate: date, currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(),
    });
    const journalId = await ctx.db.insert("journalEntries", {
      orgId: w.orgId, accountingEventId: eventId, periodId: period._id, journalNumber: `SEED-${nextKey()}`, accountingDate: date, sourceType: "manual", sourceId: nextKey(),
      category: "MANUAL", memo: "seeded manual journal", status: "POSTED", currency: "JOD", postedBy: w.posterId, postedAt: Date.now(), createdAt: Date.now(),
    });
    await ctx.db.patch(eventId, { journalEntryId: journalId });
    for (const [i, leg] of legs.entries()) {
      const amount = leg.amount ?? MANUAL;
      const currency = leg.currency ?? "JOD";
      const [debitMinor, creditMinor] = leg.side === "DEBIT" ? [amount, 0] : [0, amount];
      await ctx.db.insert("journalLines", { orgId: w.orgId, journalEntryId: journalId, lineNumber: i + 1, accountId: leg.accountId, debitMinor, creditMinor, currency, scale: currency === "JOD" ? 3 : 2, accountingDate: date, manualJournal: true });
      await incrementAccountSnapshot(ctx, { orgId: w.orgId, accountId: leg.accountId, currency, periodId: period._id, debitMinor, creditMinor, manual: true });
    }
    return journalId;
  });
}

const against = (w: World, accountId: Id<"chartOfAccounts">, side: "DEBIT" | "CREDIT", amount = MANUAL): Leg[] =>
  [{ accountId, side, amount }, { accountId: w.miscellaneous, side: side === "DEBIT" ? "CREDIT" : "DEBIT", amount }];

const checklist = (w: World) => w.asOwner.query(api.accountingPeriods.closeChecklist, { orgId: w.orgId, periodId: w.period._id });
const moved = (warnings: string[]) => warnings.filter((text) => text.startsWith(MOVED));

describe("SCRUM-1057 D5: the close warning covers every control account a reader nets, not only system accounts", () => {
  test("opening-declared custom payable account", async () => {
    const w = await world("famPay");
    await seedManual(w, against(w, w.customLiability, "CREDIT"));
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("supplier payables", "JOD", "5.000"));
  });

  test("opening-declared custom recoverable account", async () => {
    const w = await world("famRec");
    await seedManual(w, against(w, w.customAsset, "DEBIT"));
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("supplier recoverables", "JOD", "5.000"));
  });

  test("opening-declared custom partner capital account", async () => {
    const w = await world("famCap");
    await seedManual(w, against(w, w.customEquity, "CREDIT"));
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("partner capital", "JOD", "5.000"));
  });

  test("opening commission account", async () => {
    const w = await world("famCom");
    await seedManual(w, against(w, w.customCommission, "CREDIT"));
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("commission payable", "JOD", "5.000"));
  });

  test("held customer deposit pool", async () => {
    const w = await world("famDep");
    await seedManual(w, against(w, w.bySystemKey("CUSTOMER_DEPOSITS_LIABILITY")._id, "CREDIT"));
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("customer deposits", "JOD", "5.000"));
  });

  test("held customer deposit pool on a custom liability account", async () => {
    const w = await world("famDepCustom");
    expect(w.customPool).not.toBe(w.bySystemKey("CUSTOMER_DEPOSITS_LIABILITY")._id);
    await seedManual(w, against(w, w.customPool, "CREDIT"));
    expect((await checklist(w)).warnings).toContain(manualJournalMovementWarning("customer deposits", "JOD", "5.000"));
  });

  test("a manual journal on an account that is no control account changes nothing in the checklist", async () => {
    const w = await world("famCtl");
    const before = await checklist(w);
    await seedManual(w, [{ accountId: w.bySystemKey("CASH_ON_HAND")._id, side: "DEBIT" }, { accountId: w.miscellaneous, side: "CREDIT" }]);
    const after = await checklist(w);
    expect(moved(after.warnings)).toEqual([]);
    expect(after.warnings).toEqual(before.warnings);
    expect(after.blockers).toEqual(before.blockers);
  });

  test("more accounts sharing one system key than can be read gives the fixed warning, never silence", async () => {
    const w = await world("famDup");
    await seedManual(w, against(w, w.bySystemKey("PREPAID_EXPENSES")._id, "DEBIT"));
    await w.t.run(async (ctx) => {
      const original = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", w.orgId).eq("systemKey", "PREPAID_EXPENSES")).first();
      if (!original) throw new Error("the system account is missing");
      const { _id, _creationTime, ...copy } = original;
      for (let i = 0; i < 20; i += 1) await ctx.db.insert("chartOfAccounts", { ...copy, code: `${copy.code}${i}` });
    });
    expect((await checklist(w)).warnings).toContain(MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING);
  });

  test("an opening whose declaration cannot be read in full gives the fixed warning, never silence", async () => {
    const w = await world("famInc");
    await seedManual(w, against(w, w.customLiability, "CREDIT"));
    // Lose the payable's allocation: the account is still on the opening journal, but its class can no longer be proven.
    await w.t.run(async (ctx) => {
      const draft = await ctx.db.query("openingBalanceDrafts").first();
      if (!draft) throw new Error("the opening header is missing");
      await ctx.db.patch(draft._id, { allocations: draft.allocations?.filter((row) => row.rowKey !== "pay-custom") });
    });
    expect((await checklist(w)).warnings).toContain(MANUAL_JOURNAL_MOVEMENT_OVER_LIMIT_WARNING);
  });
});
