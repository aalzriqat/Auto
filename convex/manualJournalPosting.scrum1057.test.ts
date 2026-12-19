/**
 * SCRUM-1057 PR 1 stage A: the manual journal posts through the posting engine, on any active account,
 * with a physical bank named on every bank-control line.
 *
 * Runs against the shipped build: the pilot switch no longer exists (SCRUM-1057 part 3, owner ruling c26401).
 * Bank-line and trigger proofs go through the public mutations (triggers fire only through ./functions).
 * Double approve is proven serially; it rests on Convex mutations being serializable, not on a race test.
 */
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ManualJournalCurrencyCode } from "./utils/manualJournalSnapshot";
import { enqueuePendingPost } from "./accountingOutbox";
import { seedManualJournalWorld, type ManualJournalWorld } from "../test-utils/manualJournalPilotFixture";


const MODULE_GLOB = import.meta.glob("./**/*.*s");
const EVENT = "MANUAL_JOURNAL_POSTED";

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  const bankControl = accounts.find((a) => a.systemKey === "BANK_ACCOUNT")!;
  const restricted = accounts.find((a) => !a.allowManualPosting && a.systemKey !== "BANK_ACCOUNT" && a.active)!;
  const bank = await addBank(w, w.orgId, "JOD");
  return { ...w, accounts, bankControl, restricted, bank };
}

async function addBank(w: ManualJournalWorld, orgId: Id<"organizations">, currency: string, extra: { isActive?: boolean; isDeleted?: boolean } = {}) {
  return w.t.run((ctx) => ctx.db.insert("bankAccounts", {
    orgId, name: `Bank ${currency}`, currency, openingBalanceMinor: 0, openingBalanceDate: Date.now(),
    isActive: extra.isActive ?? true, isReconciliationTarget: false, createdBy: w.posterId,
    createdAt: Date.now(), updatedAt: Date.now(), isDeleted: extra.isDeleted,
  }));
}

type W = Awaited<ReturnType<typeof world>>;

function bankLines(w: W, bankAccountId: Id<"bankAccounts"> = w.bank) {
  return [
    { accountId: w.bankControl._id, bankAccountId, debitMinor: 7_000, creditMinor: 0, description: "Cash in" },
    { accountId: w.restricted._id, debitMinor: 0, creditMinor: 7_000, description: "Source" },
  ];
}

let counter = 0;
async function createDraft(w: W, over: Record<string, unknown> = {}) {
  counter += 1;
  return w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", lines: bankLines(w), idempotencyKey: `k1057_${counter}`,
    accountingDate: Date.now(), ...over,
  } as never);
}

/** Drafts the test created (the shared fixture seeds one legacy draft of its own). */
async function newDrafts(w: W) {
  return (await w.t.run((ctx) => ctx.db.query("manualJournalDrafts").collect())).filter((d) => d._id !== w.legacyDraftId).length;
}

async function journalsAndEvents(w: W) {
  return w.t.run(async (ctx) => ({
    journals: (await ctx.db.query("journalEntries").collect()).length,
    events: (await ctx.db.query("accountingEvents").collect()).length,
  }));
}

describe("SCRUM-1057 D1: no account refusals", () => {
  test("a manual journal may use an account that does not allow manual posting", async () => {
    const w = await world("d1a");
    const { draftId } = await createDraft(w);
    expect(draftId).toBeTruthy();
    expect((await w.t.run((ctx) => ctx.db.get(w.restricted._id)))?.allowManualPosting).toBe(false);
  });

  test("an inactive account is still refused", async () => {
    const w = await world("d1b");
    await w.t.run((ctx) => ctx.db.patch(w.restricted._id, { active: false }));
    await expect(createDraft(w)).rejects.toThrow(/inactive/i);
  });

  test("an account of another organization is refused", async () => {
    const w = await world("d1c");
    const foreign = await w.t.run(async (ctx) => {
      const other = await ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() });
      const { _id, _creationTime, ...row } = w.restricted;
      return ctx.db.insert("chartOfAccounts", { ...row, orgId: other });
    });
    await expect(createDraft(w, { lines: [bankLines(w)[0], { accountId: foreign, debitMinor: 0, creditMinor: 7_000 }] })).rejects.toThrow(/not found in this org/i);
  });
});

describe("SCRUM-1057 D2: bank lines name their bank", () => {
  test("a bank-control line without a bank is refused at create", async () => {
    const w = await world("d2a");
    const lines = [{ ...bankLines(w)[0], bankAccountId: undefined }, bankLines(w)[1]];
    await expect(createDraft(w, { lines })).rejects.toThrow(/must name .*bank/i);
    expect(await newDrafts(w)).toBe(0);
  });

  test("a non-bank line naming a bank is refused at create", async () => {
    const w = await world("d2b");
    const lines = [bankLines(w)[0], { ...bankLines(w)[1], bankAccountId: w.bank, debitMinor: 0, creditMinor: 7_000 }];
    await expect(createDraft(w, { lines })).rejects.toThrow(/only a bank control account line/i);
  });

  test("accounts restricted to different currencies cannot share one journal", async () => {
    const w = await world("d2r");
    const [a, b] = w.accounts.filter((x) => x.active && x.systemKey !== "BANK_ACCOUNT" && !x.currencyRestriction);
    await w.t.run(async (ctx) => { await ctx.db.patch(a._id, { currencyRestriction: "USD" }); await ctx.db.patch(b._id, { currencyRestriction: "JOD" }); });
    const lines = [{ accountId: a._id, debitMinor: 100, creditMinor: 0 }, { accountId: b._id, debitMinor: 0, creditMinor: 100 }];
    await expect(createDraft(w, { lines })).rejects.toThrow(/same currency/i);
    // SCRUM-1146: the refusal is coded so the screen can show it in Arabic.
    const error = await createDraft(w, { lines }).then(() => null, (e: { data?: { code?: string; message?: string } }) => e);
    expect(error?.data?.code).toBe(ManualJournalCurrencyCode.MIXED);
    expect(error?.data?.message).toBe("All manual journal lines must use the same currency.");
  });

  test("a bank of another organization is refused", async () => {
    const w = await world("d2c");
    const other = await w.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
    const foreignBank = await addBank(w, other, "JOD");
    await expect(createDraft(w, { lines: bankLines(w, foreignBank) })).rejects.toThrow(/not found in this organization/i);
  });

  test("an inactive bank and a deleted bank are refused", async () => {
    const w = await world("d2d");
    const inactive = await addBank(w, w.orgId, "JOD", { isActive: false });
    const deleted = await addBank(w, w.orgId, "JOD", { isDeleted: true });
    await expect(createDraft(w, { lines: bankLines(w, inactive) })).rejects.toThrow(/inactive/i);
    await expect(createDraft(w, { lines: bankLines(w, deleted) })).rejects.toThrow(/not found in this organization/i);
  });

  test("a bank in another currency sets the journal currency and posts in it", async () => {
    const w = await world("d2e");
    const usd = await addBank(w, w.orgId, "USD");
    const { draftId } = await createDraft(w, { lines: bankLines(w, usd) });
    const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
    const rows = await w.t.run(async (ctx) => ({
      entry: await ctx.db.get(journalId),
      lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect(),
    }));
    expect(rows.entry?.currency).toBe("USD");
    expect(rows.lines.every((l) => l.currency === "USD")).toBe(true);
  });

  test("two banks in different currencies on one journal are refused", async () => {
    const w = await world("d2f");
    const usd = await addBank(w, w.orgId, "USD");
    const lines = [bankLines(w)[0], { ...bankLines(w)[0], bankAccountId: usd, debitMinor: 0, creditMinor: 7_000 }];
    await expect(createDraft(w, { lines })).rejects.toThrow(/same currency/i);
  });

  test("approval re-checks the bank: a bank deactivated after the draft refuses and posts nothing", async () => {
    const w = await world("d2g");
    const { draftId } = await createDraft(w);
    await w.t.run((ctx) => ctx.db.patch(w.bank, { isActive: false }));
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/inactive/i);
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("PENDING_APPROVAL");
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  });

  test("approval refuses a persisted bank-control draft that names no bank", async () => {
    const w = await world("d2h");
    const draftId = await w.t.run((ctx) => ctx.db.insert("manualJournalDrafts", {
      orgId: w.orgId, status: "PENDING_APPROVAL", memo: "Unbanked", accountingDate: Date.now(), currency: "JOD", idempotencyKey: "persisted_unbanked",
      lines: [{ accountId: w.bankControl._id, debitMinor: 5, creditMinor: 0 }, { accountId: w.restricted._id, debitMinor: 0, creditMinor: 5 }],
      createdBy: w.posterId, createdAt: Date.now(),
    }));
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/must name .*bank/i);
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  });

  test("the idempotency fingerprint includes each line's bank and description", async () => {
    const w = await world("d2i");
    const second = await addBank(w, w.orgId, "JOD");
    const key = "fingerprint_key";
    const fixedDate = Date.UTC(new Date().getUTCFullYear(), 5, 15);
    const first = await createDraft(w, { accountingDate: fixedDate, idempotencyKey: key });
    expect((await createDraft(w, { accountingDate: fixedDate, idempotencyKey: key })).alreadyCreated).toBe(true);
    expect(first.draftId).toBeTruthy();
    await expect(createDraft(w, { accountingDate: fixedDate, idempotencyKey: key, lines: bankLines(w, second) })).rejects.toThrow(/Idempotency key reused/i);
    const changed = bankLines(w).map((l) => ({ ...l, description: "Different words" }));
    await expect(createDraft(w, { accountingDate: fixedDate, idempotencyKey: key, lines: changed })).rejects.toThrow(/Idempotency key reused/i);
  });
});

describe("SCRUM-1057 D3: approval posts one MANUAL_JOURNAL_POSTED event through the engine", () => {
  test("the journal has an event, the draft id as source, a JE number, the bank and the descriptions", async () => {
    const w = await world("d3a");
    const { draftId } = await createDraft(w);
    const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
    const rows = await w.t.run(async (ctx) => {
      const entry = await ctx.db.get(journalId);
      return {
        entry,
        event: entry?.accountingEventId ? await ctx.db.get(entry.accountingEventId) : null,
        lines: await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect(),
        draft: await ctx.db.get(draftId),
        audit: (await ctx.db.query("financialAuditLog").collect()).map((a) => a.actionType),
      };
    });
    expect(rows.event?.eventType).toBe(EVENT);
    expect(rows.event?.sourceType).toBe("manual");
    expect(rows.event?.sourceId).toBe(String(draftId));
    expect(rows.event?.idempotencyKey).toBe(`manual_journal_${draftId}`);
    expect(rows.entry).toMatchObject({ category: "MANUAL", sourceType: "manual", sourceId: String(draftId), currency: "JOD" });
    expect(rows.entry?.journalNumber.startsWith("JE-")).toBe(true);
    const bankLine = rows.lines.find((l) => l.accountId === w.bankControl._id);
    expect(bankLine?.bankAccountId).toBe(w.bank);
    expect(rows.lines.map((l) => l.description).sort()).toEqual(["Cash in", "Source"]);
    expect(rows.draft).toMatchObject({ status: "POSTED", journalEntryId: journalId });
    expect(rows.draft?.reviewedBy).toBe(w.reviewerId);
    expect(rows.audit).toContain("POST_MANUAL_JOURNAL");
    expect(rows.audit).toContain("POST_EVENT");
  });

  test("approving the same draft twice, one after the other, posts once (serial; rests on mutation serializability)", async () => {
    const w = await world("d3b");
    const { draftId } = await createDraft(w);
    await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/already been resolved/i);
    expect(await journalsAndEvents(w)).toEqual({ journals: 1, events: 1 });
  });

  test("the preparer cannot approve their own draft", async () => {
    const w = await world("d3c");
    const { draftId } = await createDraft(w);
    await expect(w.asPoster.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/cannot be the same as the poster/i);
  });

  test("a draft of another organization is not found", async () => {
    const w = await world("d3d");
    const { draftId } = await createDraft(w);
    const other = await w.t.run((ctx) => ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() }));
    await w.t.run(async (ctx) => {
      const role = await ctx.db.insert("roles", { orgId: other, name: "Finance", permissions: ["manage:finance", "view:finance"] });
      await ctx.db.insert("memberships", { orgId: other, userId: w.reviewerId, roleId: role });
      await ctx.db.insert("subscriptions", { orgId: other, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    });
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: other, draftId })).rejects.toThrow(/draft not found/i);
  });

  test("a posted manual journal cannot be re-posted by the engine under its own envelope (replay returns the same journal)", async () => {
    const w = await world("d3e");
    const { draftId } = await createDraft(w);
    const posted = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
    const again = await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    expect(again.alreadyPosted).toBe(true);
    expect(again.journalEntryId).toBe(posted.journalId);
  });
});

async function envelope(w: W, draftId: Id<"manualJournalDrafts">) {
  const draft = (await w.t.run((ctx) => ctx.db.get(draftId)))!;
  return {
    orgId: w.orgId, eventType: EVENT, sourceType: "manual", sourceId: String(draftId), eventVersion: 1,
    accountingDate: draft.accountingDate!, occurredAt: Date.now(), currency: "JOD", idempotencyKey: `manual_journal_${draftId}`,
    payload: { draftId: String(draftId), memo: draft.memo, lines: draft.lines.map((l) => ({ ...l })) } as Record<string, unknown>,
  };
}

describe("SCRUM-1057 D3: the proof hook pins the whole envelope to the stored draft", () => {
  const refusal = /could not be verified/i;

  test("control: the untampered envelope posts when a second person sends it", async () => {
    const w = await world("h0");
    const { draftId } = await createDraft(w);
    const out = await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    expect(out.alreadyPosted).toBe(false);
    expect(await journalsAndEvents(w)).toEqual({ journals: 1, events: 1 });
  });

  type Env = Awaited<ReturnType<typeof envelope>> & { branchId?: Id<"branches"> };
  type Tamper = [title: string, edit: (e: Env, w: W, branchId: Id<"branches">) => void];
  const tampers: Tamper[] = [
    ["source type", (e) => { e.sourceType = "manual_adjustment"; }],
    ["source id", (e) => { e.sourceId = "someone-else"; }],
    ["event version", (e) => { e.eventVersion = 2; }],
    ["idempotency key", (e) => { e.idempotencyKey = "manual_journal_other"; }],
    ["accounting date", (e) => { e.accountingDate += 86_400_000; }],
    ["currency", (e) => { e.currency = "USD"; }],
    ["memo", (e) => { e.payload.memo = "Another reason"; }],
    ["payload draft id", (e, w) => { e.payload.draftId = String(w.orgId); }],
    ["line amount", (e) => { const l = e.payload.lines as { debitMinor: number; creditMinor: number }[]; l[0].debitMinor += 1; l[1].creditMinor += 1; }],
    ["line account", (e, w) => { (e.payload.lines as { accountId: string }[])[1].accountId = String(w.manualAccounts[0]._id); }],
    ["line bank", (e) => { delete (e.payload.lines as { bankAccountId?: string }[])[0].bankAccountId; }],
    ["line description", (e) => { (e.payload.lines as { description?: string }[])[0].description = "Edited"; }],
    ["line order", (e) => { (e.payload.lines as unknown[]).reverse(); }],
    ["extra line", (e, w) => { (e.payload.lines as unknown[]).push({ accountId: String(w.manualAccounts[0]._id), debitMinor: 0, creditMinor: 0 }); }],
    ["unknown payload key", (e) => { e.payload.extra = true; }],
    ["branch (the draft has none)", (e, _w, branchId) => { e.branchId = branchId; }],
  ];
  test.each(tampers)("a tampered %s is refused and posts nothing", async (_title, edit) => {
    const w = await world("h1");
    const { draftId } = await createDraft(w);
    const e: Env = await envelope(w, draftId);
    const branchId = await w.t.run((ctx) => ctx.db.insert("branches", { orgId: w.orgId, name: "Tamper branch", isActive: true }));
    edit(e, w, branchId);
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, e as never)).rejects.toThrow(refusal);
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  });

  /** Balanced, valid tampers that change exactly one thing, so only that pin can refuse them (each asserts the pin's own message). */
  const plain = (w: W, n: number) => w.accounts.filter((a) => a.active && a.systemKey !== "BANK_ACCOUNT" && !a.currencyRestriction).slice(0, n);
  type L = { accountId: string; bankAccountId?: string; debitMinor: number; creditMinor: number; extra?: boolean };
  const lineOf = (accountId: unknown, debitMinor: number, creditMinor: number) => ({ accountId: accountId as Id<"chartOfAccounts">, debitMinor, creditMinor });
  async function postTampered(tag: string, lines: (w: W) => unknown[], edit: (ls: L[], w: W) => void) {
    const w = await world(tag);
    const { draftId } = await createDraft(w, { lines: lines(w) });
    const e = await envelope(w, draftId);
    edit(e.payload.lines as L[], w);
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, e as never)).rejects.toThrow(refusal);
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  }
  const debits = (w: W) => { const [a, b, c] = plain(w, 3); return [lineOf(a._id, 6_000, 0), lineOf(b._id, 4_000, 0), lineOf(c._id, 0, 10_000)]; };
  const credits = (w: W) => { const [a, b, c] = plain(w, 3); return [lineOf(a._id, 10_000, 0), lineOf(b._id, 0, 6_000), lineOf(c._id, 0, 4_000)]; };

  test("a balanced move of debit between two lines is refused by the line pin", async () => {
    await postTampered("h7", debits, (ls) => { ls[0].debitMinor -= 1_000; ls[1].debitMinor += 1_000; });
  });
  test("a balanced move of credit between two lines is refused by the line pin", async () => {
    await postTampered("h8", credits, (ls) => { ls[1].creditMinor -= 1_000; ls[2].creditMinor += 1_000; });
  });
  test("an extra balanced pair of lines is refused by the line count pin", async () => {
    await postTampered("h9", debits, (ls, w) => { const [a, b] = plain(w, 2); ls.push(lineOf(a._id, 5, 0) as L, lineOf(b._id, 0, 5) as L); });
  });
  test("swapping a bank line to another valid bank of the same currency is refused by the line pin", async () => {
    const w = await world("h10");
    const other = await addBank(w, w.orgId, "JOD");
    const { draftId } = await createDraft(w);
    const e = await envelope(w, draftId);
    (e.payload.lines as L[])[0].bankAccountId = String(other);
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, e as never)).rejects.toThrow(refusal);
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  });
  test("a USD journal posted under a JOD envelope currency is refused by the currency pin", async () => {
    const w = await world("h12");
    const [a, b] = plain(w, 2);
    await w.t.run(async (ctx) => { await ctx.db.patch(a._id, { currencyRestriction: "USD" }); });
    const { draftId } = await createDraft(w, { lines: [lineOf(a._id, 100, 0), lineOf(b._id, 0, 100)] });
    const e = await envelope(w, draftId);
    e.currency = "JOD";
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, e as never)).rejects.toThrow(refusal);
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  });
  test("an unknown key inside a payload line is refused", async () => {
    await postTampered("h11", debits, (ls) => { ls[0].extra = true; });
  });

  test("the preparer cannot post their own draft through the engine", async () => {
    const w = await world("h2");
    const { draftId } = await createDraft(w);
    await expect(w.asPoster.mutation(internal.accountingLedger.post, await envelope(w, draftId))).rejects.toThrow(/cannot be the same as the poster/i);
  });

  test("a draft that is no longer pending is refused", async () => {
    const w = await world("h3");
    const { draftId } = await createDraft(w);
    await w.t.run((ctx) => ctx.db.patch(draftId, { status: "REJECTED" }));
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId))).rejects.toThrow(refusal);
  });

  test("a draft of another organization is refused", async () => {
    const w = await world("h4");
    const { draftId } = await createDraft(w);
    const e = await envelope(w, draftId);
    const other = await w.t.run(async (ctx) => {
      const o = await ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() });
      const draft = (await ctx.db.get(draftId))!;
      const { _id, _creationTime, ...row } = draft;
      const foreign = await ctx.db.insert("manualJournalDrafts", { ...row, orgId: o, idempotencyKey: "foreign" });
      return foreign;
    });
    e.sourceId = String(other);
    e.idempotencyKey = `manual_journal_${other}`;
    e.payload.draftId = String(other);
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, e as never)).rejects.toThrow(refusal);
  });

  test("an account of another organization in the stored draft is refused by the engine", async () => {
    const w = await world("h5");
    const { draftId } = await createDraft(w);
    const foreign = await w.t.run(async (ctx) => {
      const other = await ctx.db.insert("organizations", { name: "Other", createdAt: Date.now() });
      const { _id, _creationTime, ...row } = w.restricted;
      return ctx.db.insert("chartOfAccounts", { ...row, orgId: other });
    });
    await w.t.run(async (ctx) => {
      const d = (await ctx.db.get(draftId))!;
      await ctx.db.patch(draftId, { lines: [d.lines[0], { ...d.lines[1], accountId: foreign }] });
    });
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId))).rejects.toThrow();
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  });

  test("the outbox ingress refuses this event type", async () => {
    const w = await world("h6");
    const { draftId } = await createDraft(w);
    const e = await envelope(w, draftId);
    await expect(w.t.run((ctx) => enqueuePendingPost(ctx, { ...e, actorId: w.reviewerId } as never, "test"))).rejects.toThrow(/cannot be queued/i);
    expect(await w.t.run((ctx) => ctx.db.query("pendingAccountingEvents").collect())).toHaveLength(0);
  });
});

describe("SCRUM-1057 D7 and D8: feature check, impersonation, reason", () => {
  test("an organization without the accounting plan is refused at create, approve and reject", async () => {
    const w = await world("g1");
    const { draftId } = await createDraft(w);
    await w.t.run(async (ctx) => {
      const sub = await ctx.db.query("subscriptions").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).unique();
      await ctx.db.patch(sub!._id, { status: "cancelled" as never });
    });
    await expect(createDraft(w)).rejects.toThrow(/upgrade required/i);
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/upgrade required/i);
    await expect(w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "no" })).rejects.toThrow(/upgrade required/i);
  });

  test("a support (impersonation) session is refused at create, approve and reject", async () => {
    const w = await world("g2");
    const { draftId } = await createDraft(w);
    await w.t.run(async (ctx) => {
      const membership = await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", w.orgId).eq("userId", w.reviewerId)).unique();
      const grantId = await ctx.db.insert("impersonationGrants", {
        actorUserId: w.reviewerId, targetUserId: w.posterId, orgId: w.orgId, membershipId: membership!._id,
        reason: "Synthetic support session", grantedAt: Date.now(), expiresAt: Date.now() + 60_000,
      });
      await ctx.db.patch(membership!._id, { impersonationGrantId: grantId });
    });
    await expect(w.asReviewer.mutation(api.financialAudit.createManualJournal, { orgId: w.orgId, memo: "m", lines: bankLines(w), idempotencyKey: "imp", accountingDate: Date.now() }))
      .rejects.toThrow(/use your own finance account/i);
    await expect(w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/use your own finance account/i);
    await expect(w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "no" })).rejects.toThrow(/use your own finance account/i);
    expect(await journalsAndEvents(w)).toEqual({ journals: 0, events: 0 });
  });

  test("a memo that is only spaces is refused; a real reason is accepted", async () => {
    const w = await world("g3");
    await expect(createDraft(w, { memo: "   \n " })).rejects.toThrow(/reason/i);
    expect(await newDrafts(w)).toBe(0);
    expect((await createDraft(w, { memo: "  Real reason  " })).draftId).toBeTruthy();
  });

  test("a second person can still reject a pending draft", async () => {
    const w = await world("g4");
    const { draftId } = await createDraft(w);
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Not needed" });
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("REJECTED");
  });
});

describe("SCRUM-1057 (Seat 2 B2): a draft whose journal the engine already posted cannot be rejected", () => {
  test("rejecting a draft after the internal door posted its envelope is refused, and approve then converges on the one journal", async () => {
    const w = await world("rj1");
    const { draftId } = await createDraft(w);
    const posted = await w.asReviewer.mutation(internal.accountingLedger.post, await envelope(w, draftId));
    expect(await journalsAndEvents(w)).toEqual({ journals: 1, events: 1 });
    await expect(w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Changed my mind" }))
      .rejects.toThrow(/already been posted and cannot be rejected/i);
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("PENDING_APPROVAL");
    const done = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
    expect(done.journalId).toBe(posted.journalEntryId);
    expect(await w.t.run((ctx) => ctx.db.get(draftId))).toMatchObject({ status: "POSTED", journalEntryId: posted.journalEntryId });
    expect(await journalsAndEvents(w)).toEqual({ journals: 1, events: 1 });
  });

  test("control: a draft nothing has posted is still rejected", async () => {
    const w = await world("rj2");
    const { draftId } = await createDraft(w);
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Not needed" });
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("REJECTED");
  });
  test.each([
    ["another source type", { sourceType: "other_source" }],
    ["another source id", { sourceId: "another_source_id" }],
  ])("an event under the draft's key that belongs to %s does not stop the rejection", async (_title, over) => {
    const w = await world("rj3");
    const { draftId } = await createDraft(w);
    await w.t.run((ctx) => ctx.db.insert("accountingEvents", {
      orgId: w.orgId, eventType: EVENT, sourceType: "manual", sourceId: String(draftId), eventVersion: 1, idempotencyKey: `manual_journal_${draftId}`,
      occurredAt: Date.now(), accountingDate: Date.now(), currency: "JOD", payload: {}, status: "POSTED", createdBy: w.posterId, createdAt: Date.now(), ...over,
    } as never));
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Not needed" });
    expect((await w.t.run((ctx) => ctx.db.get(draftId)))?.status).toBe("REJECTED");
  });
});
