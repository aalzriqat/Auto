import { afterEach, describe, expect, test, vi } from "vitest";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { previewRecognition } from "../test-utils/preSystemRecognitionFixture";
import {
  ALLOCATION, CORRECTED, door, ledgerSoundProblems, net, OPENING_RETAINED, receive, RECEIVABLE, RETAINED, rowsSum, seedClaimWorld, SUSPENSE_KEY, type ClaimWorld,
} from "../test-utils/openingClaimFixture";
import { dictionaries } from "../lib/i18n/dictionaries";
import { JOURNAL_DISPLAY_EVENT_TYPES } from "./accounting/journalDisplay";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

/**
 * SCRUM-1019 opening supplier-claim correction (3 of 4): the readers. The receipt command and the pre-system ceiling read the
 * ONE proof; a broken proof makes both unavailable, never zero. Reconciliations stay available with zero difference.
 */
const allow = vi.hoisted(() => ({ org: undefined as string | undefined, items: undefined as unknown, owners: undefined as string[] | undefined }));
vi.mock("./utils/scrum1019Items", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019Items")>();
  return {
    ...actual,
    get SCRUM1019_ORG_ID() { return allow.org ?? actual.SCRUM1019_ORG_ID; },
    get SCRUM1019_OWNER_IDS() { return allow.owners ?? actual.SCRUM1019_OWNER_IDS; },
  };
});
vi.mock("./utils/scrum1019OpeningClaimItems", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utils/scrum1019OpeningClaimItems")>();
  return { ...actual, get SCRUM1019_OPENING_CLAIM_ITEMS() { return (allow.items as typeof actual.SCRUM1019_OPENING_CLAIM_ITEMS | undefined) ?? actual.SCRUM1019_OPENING_CLAIM_ITEMS; } };
});

const MODULES = import.meta.glob("./**/*.*s");
const tables = Object.keys(schema.tables);
async function seedWorld(label: string): Promise<ClaimWorld> {
  const w = await seedClaimWorld(MODULES, label);
  allow.org = w.orgId;
  allow.items = [w.item];
  allow.owners = [w.ownerId, w.owner2Id];
  return w;
}
afterEach(() => {
  vi.useRealTimers();
  allow.org = undefined;
  allow.items = undefined;
  allow.owners = undefined;
});

/** The apply event, its journal and its three lines, read straight from the tables. */
async function applied(w: ClaimWorld) {
  return await w.t.run(async (ctx) => {
    const event = (await ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).collect())
      .find((e) => e.eventType === "OPENING_SUPPLIER_CLAIM_CORRECTED" && e.eventVersion === 1);
    if (!event?.journalEntryId) throw new Error("no applied correction");
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", event.journalEntryId!)).collect();
    const keyed = await Promise.all(lines.map(async (line) => ({ line, key: (await ctx.db.get(line.accountId))?.systemKey })));
    return { eventId: event._id, journalId: event.journalEntryId, credit: keyed.find((k) => k.key === RECEIVABLE)!, suspense: keyed.find((k) => k.key === SUSPENSE_KEY)!, debits: keyed.filter((k) => k.line.debitMinor > 0) };
  });
}

const preview = (w: ClaimWorld) => w.owner.query(previewRecognition, { orgId: w.orgId });
const reconciliations = async (w: ClaimWorld) => ({
  receivables: await w.owner.query(api.accountingReports.supplierReceivablesReconciliation, { orgId: w.orgId }),
  recoverables: await w.owner.query(api.accountingReports.supplierRecoverablesReconciliation, { orgId: w.orgId }),
});

describe("the receipt command reads the corrected amount", () => {
  test("opening claim correction receipt of exactly the corrected remaining is accepted", async () => {
    const w = await seedWorld("receipt-exact");
    await door(w, "apply");
    const result = await receive(w, CORRECTED, "oc-exact");
    expect(result).toMatchObject({ amountRecoveredMinor: CORRECTED, remainingMinor: 0, status: "RECOVERED" });
    expect(await ledgerSoundProblems(w)).toEqual([]);
  });

  test("opening claim correction receipt of one minor unit above the corrected remaining is refused through the command", async () => {
    const w = await seedWorld("receipt-over");
    await door(w, "apply");
    const before = await dbSnapshot(w.t, tables);
    await expect(receive(w, CORRECTED + 1, "oc-over")).rejects.toThrow(/more than the supplier still owes/);
    expect(await dbSnapshot(w.t, tables)).toEqual(before);
  });

  test("opening claim correction receipt of the old full amount is refused after the apply and accepted again after the undo", async () => {
    const w = await seedWorld("receipt-undo");
    await door(w, "apply");
    await expect(receive(w, ALLOCATION, "oc-old")).rejects.toThrow(/more than the supplier still owes/);
    await door(w, "undo");
    const result = await receive(w, ALLOCATION, "oc-old-2");
    expect(result).toMatchObject({ remainingMinor: 0, status: "RECOVERED" });
  });
});

describe("a broken proof makes both readers unavailable, never zero", () => {
  test("opening claim correction with a healthy proof both readers are available and read the correction", async () => {
    const w = await seedWorld("healthy");
    expect(await preview(w)).toMatchObject({ available: true, remainingCeilingMinor: OPENING_RETAINED });
    await door(w, "apply");
    expect(await preview(w)).toMatchObject({ available: true, openingNetRetainedMinor: OPENING_RETAINED, remainingCeilingMinor: OPENING_RETAINED - RETAINED });
    await expect(receive(w, 1, "oc-healthy")).resolves.toMatchObject({ status: "PARTIALLY_RECOVERED" });
  });

  test("opening claim correction an event whose credit line is on another account makes the proof unavailable", async () => {
    const w = await seedWorld("credit-elsewhere");
    await door(w, "apply");
    const stored = await applied(w);
    const suspense = w.account(SUSPENSE_KEY);
    await w.t.run((ctx) => ctx.db.patch(stored.credit.line._id, { accountId: suspense }));
    await expect(receive(w, 1, "oc-elsewhere")).rejects.toThrow(/cannot be verified/);
    expect(await preview(w)).toMatchObject({ available: false, blockedReason: "PRE_SYSTEM_UNAVAILABLE", remainingCeilingMinor: null });
  });

  test("opening claim correction a tampered line makes both readers unavailable", async () => {
    const w = await seedWorld("tampered");
    await door(w, "apply");
    const stored = await applied(w);
    const debit = stored.debits.find((d) => d.key !== SUSPENSE_KEY)!;
    await w.t.run((ctx) => ctx.db.patch(debit.line._id, { debitMinor: debit.line.debitMinor + 1 }));
    await expect(receive(w, 1, "oc-tampered")).rejects.toThrow(/cannot be verified/);
    expect(await preview(w)).toMatchObject({ available: false, blockedReason: "PRE_SYSTEM_UNAVAILABLE" });
  });

  test("opening claim correction a suspense line on the wrong side makes both readers unavailable", async () => {
    const w = await seedWorld("suspense-side");
    await door(w, "apply");
    const stored = await applied(w);
    await w.t.run((ctx) => ctx.db.patch(stored.suspense.line._id, { debitMinor: stored.suspense.line.creditMinor, creditMinor: 0 }));
    await expect(receive(w, 1, "oc-side")).rejects.toThrow(/cannot be verified/);
    expect(await preview(w)).toMatchObject({ available: false, blockedReason: "PRE_SYSTEM_UNAVAILABLE" });
  });

  test("opening claim correction an event that is not POSTED makes both readers unavailable", async () => {    const w = await seedWorld("not-posted");
    await door(w, "apply");
    const stored = await applied(w);
    await w.t.run((ctx) => ctx.db.patch(stored.eventId, { status: "FAILED" }));
    await expect(receive(w, 1, "oc-failed")).rejects.toThrow(/cannot be verified/);
    expect(await preview(w)).toMatchObject({ available: false, blockedReason: "PRE_SYSTEM_UNAVAILABLE" });
  });

  test("opening claim correction an event whose journal is missing makes both readers unavailable", async () => {
    const w = await seedWorld("journal-missing");
    await door(w, "apply");
    const stored = await applied(w);
    await w.t.run(async (ctx) => {
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", stored.journalId)).collect();
      for (const line of lines) await ctx.db.delete(line._id);
      await ctx.db.delete(stored.journalId);
    });
    await expect(receive(w, 1, "oc-nojournal")).rejects.toThrow(/cannot be verified/);
    expect(await preview(w)).toMatchObject({ available: false, blockedReason: "PRE_SYSTEM_UNAVAILABLE" });
  });
});

describe("reconciliations and other organisations", () => {
  test("opening claim correction supplier recoverables reconciliation stays available with zero difference after the apply and the undo", async () => {
    const w = await seedWorld("reconcile");
    const check = async () => {
      const { receivables, recoverables } = await reconciliations(w);
      expect(recoverables).toMatchObject({ status: "AVAILABLE", isReconciled: true });
      expect(recoverables.unavailableReason).toBeUndefined();
      expect(Object.values(recoverables.byCurrency).map((c) => c.discrepancyMinor)).toEqual([0]);
      expect(receivables).toMatchObject({ status: "AVAILABLE" });
      expect(Object.values(receivables.byCurrency).map((c) => c.discrepancyMinor)).toEqual([0]);
    };
    await check();
    await door(w, "apply");
    await check();
    await receive(w, 500_000, "oc-recon");
    await check();
    await door(w, "undo");
    await check();
    expect((await net(w))[RECEIVABLE]).toBe(await rowsSum(w));
  });

  test("opening claim correction another organisation with an opening recoverable row is unaffected", async () => {
    const w = await seedWorld("other-org");
    const otherRow = w.other.recoveries["oballoc-5"] as Id<"supplierCostRecoveries">;
    const otherBefore = await w.t.run((ctx) => ctx.db.get(otherRow));
    const otherNetBefore = await net(w, w.other.orgId);
    await door(w, "apply");
    expect(await w.t.run((ctx) => ctx.db.get(otherRow))).toEqual(otherBefore);
    expect(await net(w, w.other.orgId)).toEqual(otherNetBefore);
    const result = await w.other.owner.mutation(api.supplierCostRecoveries.recordReceipt, {
      orgId: w.other.orgId, recoveryId: otherRow, amountMinor: ALLOCATION, method: "CASH", receivedDate: Date.now() - 60_000, idempotencyKey: "oc-other-full",
    });
    expect(result).toMatchObject({ status: "RECOVERED" });
    expect((await w.t.run((ctx) => ctx.db.get(otherRow)))?.amountRecoveredMinor).toBe(ALLOCATION);
  });
});

describe("the journal label", () => {
  test("opening claim correction journal display label resolves in English and Arabic", () => {
    expect(JOURNAL_DISPLAY_EVENT_TYPES).toContain("OPENING_SUPPLIER_CLAIM_CORRECTED");
    const en = (dictionaries.en as Record<string, string>).JournalEvent_OPENING_SUPPLIER_CLAIM_CORRECTED;
    const ar = (dictionaries.ar as Record<string, string>).JournalEvent_OPENING_SUPPLIER_CLAIM_CORRECTED;
    expect(en).toBe("Opening supplier claim corrected");
    expect(ar).toMatch(/[؀-ۿ]/);
  });
});
