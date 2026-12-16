/**
 * SCRUM-1142: a manual journal posts in exactly the currency, and with exactly the minor-unit amounts, that its preparer
 * saved. Approval never re-interprets a draft's amounts in another currency or scale; if what approval would resolve now
 * differs from the saved currency it is REFUSED (code MANUAL_JOURNAL_CURRENCY_CHANGED), the draft stays pending and
 * nothing is written. Design: docs/design/scrum1142-journal-currency-snapshot.md.
 *
 * Labels: "RED" = fails on origin/main for BEHAVIOUR (a wrong posting or a missing refusal); "PIN" = already green on main,
 * kept as a regression pin.
 */
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { seedManualJournalWorld, type ManualJournalWorld } from "../test-utils/manualJournalPilotFixture";
import { canonicalCurrency } from "./utils/manualJournalSnapshot";

const MODULE_GLOB = import.meta.glob("./**/*.*s");
const ALL_TABLES = Object.keys(schema.tables);
const CHANGED = "MANUAL_JOURNAL_CURRENCY_CHANGED";
const UNRECORDED = "MANUAL_JOURNAL_CURRENCY_UNRECORDED";
const NOT_AS_ENTERED = "MANUAL_JOURNAL_CURRENCY_NOT_AS_ENTERED";
const LOCKED = "ORG_CURRENCY_LOCKED_BY_MANUAL_JOURNAL_DRAFT";

const FIXED_DATE = Date.now();
let counter = 0;
const nextKey = (prefix: string) => `${prefix}_${(counter += 1)}`;

async function world(tag: string) {
  return seedManualJournalWorld(MODULE_GLOB, tag);
}

/** 12.500 JOD: the figure of the ticket. */
function lines12500(w: ManualJournalWorld) {
  return [
    { accountId: w.manualAccounts[0]._id, debitMinor: 12500, creditMinor: 0 },
    { accountId: w.manualAccounts[1]._id, debitMinor: 0, creditMinor: 12500 },
  ];
}

async function create(w: ManualJournalWorld, extra: { expectedCurrency?: string; key?: string } = {}) {
  return w.asPoster.mutation(api.financialAudit.createManualJournal, {
    orgId: w.orgId, memo: "Reason for the entry", lines: lines12500(w), idempotencyKey: extra.key ?? nextKey("k1142"),
    accountingDate: FIXED_DATE, ...(extra.expectedCurrency !== undefined ? { expectedCurrency: extra.expectedCurrency } : {}),
  });
}

const approve = (w: ManualJournalWorld, draftId: Id<"manualJournalDrafts">, as: "asReviewer" | "asPoster" = "asReviewer") =>
  w[as].mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });

async function setOrgCurrency(w: ManualJournalWorld, currency: string) {
  await w.t.run(async (ctx) => {
    const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).unique();
    await ctx.db.patch(row!._id, { currency });
  });
}

/** The stored organization currency, read back from the settings row. */
const readOrgCurrency = (w: ManualJournalWorld) =>
  w.t.run(async (ctx) => (await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).unique())?.currency);

async function restrict(w: ManualJournalWorld, index: 0 | 1, currencyRestriction: string | undefined) {
  await w.t.run((ctx) => ctx.db.patch(w.manualAccounts[index]._id, { currencyRestriction }));
}

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? `UNCODED:${String(error)}`;
  }
  return undefined;
}

const draftOf = (w: ManualJournalWorld, id: Id<"manualJournalDrafts">) => w.t.run((ctx) => ctx.db.get(id));
const counts = (w: ManualJournalWorld) => w.t.run(async (ctx) => ({
  journals: (await ctx.db.query("journalEntries").collect()).length,
  events: (await ctx.db.query("accountingEvents").collect()).length,
  lines: (await ctx.db.query("journalLines").collect()).length,
  drafts: (await ctx.db.query("manualJournalDrafts").collect()).length,
}));

/** A draft written before SCRUM-1142: pending, valid in every other way, no saved currency. */
function legacyDraft(w: ManualJournalWorld, currency: string | undefined, key: string) {
  return w.t.run((ctx) => ctx.db.insert("manualJournalDrafts", {
    orgId: w.orgId, status: "PENDING_APPROVAL", memo: "Legacy no currency", lines: lines12500(w), accountingDate: Date.now(),
    idempotencyKey: key, createdBy: w.posterId, createdAt: Date.now(), ...(currency !== undefined ? { currency } : {}),
  }));
}

describe("SCRUM-1142 the one currency rule", () => {
  test.each([
    [" USD", "USD"], ["usd", "USD"], ["JOD", "JOD"], [" jod ", "JOD"], ["XYZ", null], ["", null], ["   ", null], [undefined, null], [null, null],
  ] as const)("canonicalCurrency(%j) is %j", (input, expected) => {
    expect(canonicalCurrency(input)).toBe(expected);
  });
});

describe("SCRUM-1142 create saves the currency", () => {
  test("RED 1: an organization in USD saves the draft in USD (and an older client with no expectedCurrency still saves)", async () => {
    const w = await world("c1142_usd");
    await setOrgCurrency(w, "USD");
    const { draftId } = await create(w);
    expect((await draftOf(w, draftId))?.currency).toBe("USD");
  });

  test("RED 2: a restricted account's currency wins over the organization currency", async () => {
    const w = await world("c1142_restr");
    await restrict(w, 0, "USD");
    const { draftId } = await create(w);
    expect((await draftOf(w, draftId))?.currency).toBe("USD");
  });

  test("RED 2b: a restriction typed ' usd' is saved canonical (trimmed, upper-case) and posts as USD", async () => {
    const w = await world("c1142_canon");
    await restrict(w, 0, " usd");
    const { draftId } = await create(w);
    expect((await draftOf(w, draftId))?.currency).toBe("USD");
    const { journalId } = await approve(w, draftId);
    expect((await w.t.run((ctx) => ctx.db.get(journalId)))?.currency).toBe("USD");
  });

  test("PIN 2c: an unsupported restriction code cannot be saved at all", async () => {
    const w = await world("c1142_unsup");
    await restrict(w, 0, "XYZ");
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expect(create(w)).rejects.toThrow(/Unsupported or unrecognised currency/);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });

  test("RED 16: expectedCurrency equal to the resolved currency saves (compared canonical: ' usd' equals USD)", async () => {
    const w = await world("c1142_exp_ok");
    await setOrgCurrency(w, "USD");
    const { draftId } = await create(w, { expectedCurrency: " usd" });
    expect((await draftOf(w, draftId))?.currency).toBe("USD");
  });

  test("RED 17: expectedCurrency that differs from the resolved currency is refused before any write", async () => {
    const w = await world("c1142_exp_bad");
    await restrict(w, 0, "USD"); // the journal resolves to USD, the screen converted with JOD
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(create(w, { expectedCurrency: "JOD" }))).toBe(NOT_AS_ENTERED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });

  test("RED 17b: an unsupported expectedCurrency is refused the same way", async () => {
    const w = await world("c1142_exp_unsup");
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(create(w, { expectedCurrency: "XYZ" }))).toBe(NOT_AS_ENTERED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });
});

describe("SCRUM-1142 idempotent replay never re-resolves", () => {
  test("PIN 19 (guards the lookup-first order): create, drift, replay with the same key and expectedCurrency returns the original draft", async () => {
    const w = await world("c1142_replay");
    const key = nextKey("replay");
    const first = await create(w, { key, expectedCurrency: "JOD" });
    await setOrgCurrency(w, "USD");
    const replay = await create(w, { key, expectedCurrency: "JOD" });
    expect(replay.alreadyCreated).toBe(true);
    expect(replay.draftId).toEqual(first.draftId);
    expect((await counts(w)).drafts).toBe(2); // the fixture's own pending draft plus the one created here
  });

  test("RED 20: a replay whose expectedCurrency differs from the STORED currency is refused", async () => {
    const w = await world("c1142_replay_bad");
    const key = nextKey("replay");
    await create(w, { key, expectedCurrency: "JOD" });
    expect(await codeOf(create(w, { key, expectedCurrency: "USD" }))).toBe(NOT_AS_ENTERED);
    expect((await counts(w)).drafts).toBe(2); // the fixture's own pending draft plus the one created here
  });

  test.each([[" jod "], ["Jod"], ["JOD "]])("PIN 20b: a replay whose expectedCurrency %j equals the stored JOD canonically returns the original draft", async (spelled) => {
    const w = await world(`c1142_replay_canon_${spelled.replace(/\W/g, "s")}`);
    const key = nextKey("replay");
    const first = await create(w, { key, expectedCurrency: "JOD" });
    const replay = await create(w, { key, expectedCurrency: spelled });
    expect(replay).toEqual({ alreadyCreated: true, draftId: first.draftId });
  });

  test("PIN 21: a replay of a legacy draft (no saved currency) with the same content still returns it", async () => {
    const w = await world("c1142_replay_legacy");
    const draftId = await legacyDraft(w, undefined, "legacy_replay_key");
    const replay = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
      orgId: w.orgId, memo: "Legacy no currency", lines: lines12500(w), idempotencyKey: "legacy_replay_key",
      accountingDate: (await draftOf(w, draftId))!.accountingDate,
    });
    expect(replay).toEqual({ alreadyCreated: true, draftId });
  });
});

describe("SCRUM-1142 approval refuses a drifted currency", () => {
  test("RED 3: the org currency switched JOD to USD after a 12.500 JOD draft is refused, nothing is written", async () => {
    const w = await world("c1142_org");
    const { draftId } = await create(w);
    await setOrgCurrency(w, "USD");
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(approve(w, draftId))).toBe(CHANGED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    expect((await draftOf(w, draftId))?.status).toBe("PENDING_APPROVAL");
    expect(await counts(w)).toMatchObject({ journals: 0, events: 0, lines: 0 });
  });

  test.each([
    ["none to USD", undefined, "USD"],
    ["USD to none (empty string)", "USD", ""],
    ["USD to AED", "USD", "AED"],
  ] as const)("RED 4: a restriction changed %s between create and approve is refused", async (_name, atCreate, atApprove) => {
    const w = await world(`c1142_restr_${_name.replace(/\W/g, "")}`);
    await restrict(w, 0, atCreate);
    const { draftId } = await create(w);
    await restrict(w, 0, atApprove);
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(approve(w, draftId))).toBe(CHANGED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });

  test("RED 4b: the refusal carries the saved and the current currency for the message", async () => {
    const w = await world("c1142_payload");
    const { draftId } = await create(w);
    await setOrgCurrency(w, "USD");
    const data = await approve(w, draftId).then(() => null, (error: { data?: Record<string, unknown> }) => error.data ?? null);
    expect(data).toMatchObject({ code: CHANGED, savedCurrency: "JOD", currentCurrency: "USD" });
  });

  test("RED 4c: an account restriction changed through the real chartOfAccounts.update mutation is refused, nothing is written", async () => {
    const w = await world("c1142_restr_real");
    const { draftId } = await create(w);
    await w.asOwner.mutation(api.chartOfAccounts.update, { orgId: w.orgId, accountId: w.manualAccounts[0]._id, currencyRestriction: "USD" });
    expect((await w.t.run((ctx) => ctx.db.get(w.manualAccounts[0]._id)))?.currencyRestriction).toBe("USD");
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(approve(w, draftId))).toBe(CHANGED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    expect((await draftOf(w, draftId))?.status).toBe("PENDING_APPROVAL");
    expect(await counts(w)).toMatchObject({ journals: 0, events: 0, lines: 0 });
  });

  test("PIN 5: with no change the journal, event and lines carry the saved currency, its scale and the draft's amounts", async () => {
    const w = await world("c1142_ok");
    await setOrgCurrency(w, "USD");
    const { draftId } = await create(w);
    const { journalId } = await approve(w, draftId);
    const { journal, event, rows } = await w.t.run(async (ctx) => {
      const journal = (await ctx.db.get(journalId))!;
      return {
        journal, event: (await ctx.db.get(journal.accountingEventId!))!,
        rows: await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalId)).collect(),
      };
    });
    expect(journal.currency).toBe("USD");
    expect(event.currency).toBe("USD");
    expect(rows.map((r) => [r.currency, r.scale, r.debitMinor, r.creditMinor])).toEqual([["USD", 2, 12500, 0], ["USD", 2, 0, 12500]]);
  });

  test("RED 6: a refused draft is rejected by the approver, re-entered, and posts in the new currency", async () => {
    const w = await world("c1142_reenter");
    const { draftId } = await create(w);
    await setOrgCurrency(w, "USD");
    expect(await codeOf(approve(w, draftId))).toBe(CHANGED);
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Currency changed" });
    const again = await create(w);
    expect((await draftOf(w, again.draftId))?.currency).toBe("USD");
    const { journalId } = await approve(w, again.draftId);
    expect((await w.t.run((ctx) => ctx.db.get(journalId)))?.currency).toBe("USD");
  });

  test("RED 7: a legacy draft with no saved currency is refused as unrecorded and stays pending", async () => {
    const w = await world("c1142_legacy");
    const draftId = await legacyDraft(w, undefined, "legacy_key_7");
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(approve(w, draftId))).toBe(UNRECORDED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Legacy" });
    expect((await draftOf(w, draftId))?.status).toBe("REJECTED");
  });

  test.each(["", "jod", " USD", "XYZ"])("RED 8: a stored currency %j (not canonical or not supported) is refused as unrecorded", async (stored) => {
    const w = await world(`c1142_malformed_${stored.trim() || "empty"}`);
    const draftId = await legacyDraft(w, stored, `malformed_key_${stored.trim() || "empty"}`);
    expect(await codeOf(approve(w, draftId))).toBe(UNRECORDED);
    expect(await counts(w)).toMatchObject({ journals: 0, events: 0 });
  });

  test("PIN 13: the same-person rule is reported before the currency refusal", async () => {
    const w = await world("c1142_sod");
    const { draftId } = await create(w);
    await setOrgCurrency(w, "USD");
    await expect(approve(w, draftId, "asPoster")).rejects.toThrow(/reviewer cannot be the same as the poster/i);
  });

  test("PIN 12: approving a posted draft a second time is refused and posts nothing more", async () => {
    const w = await world("c1142_twice");
    const { draftId } = await create(w);
    const first = await approve(w, draftId);
    await expect(approve(w, draftId)).rejects.toThrow(/already been resolved/i);
    expect((await counts(w)).journals).toBe(1);
    expect((await draftOf(w, draftId))?.journalEntryId).toEqual(first.journalId);
  });

  test("PIN 14: a finance member of another organization cannot approve this organization's draft", async () => {
    const w = await world("c1142_tenant");
    const { draftId } = await create(w);
    await w.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
      const roleId = await ctx.db.insert("roles", { orgId, name: "Finance", permissions: ["manage:finance", "view:finance"] });
      const userId = await ctx.db.insert("users", { clerkId: "c1142_outsider", email: "o@example.com", name: "Outsider" });
      await ctx.db.insert("memberships", { orgId, userId, roleId });
    });
    const outsider = w.t.withIdentity({ subject: "c1142_outsider", clerkId: "c1142_outsider" });
    const before = await dbSnapshot(w.t, ALL_TABLES);
    await expect(outsider.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId })).rejects.toThrow(/UNAUTHORIZED/);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });
});

describe("SCRUM-1142 the internal posting door cannot post a drifted draft", () => {
  function envelope(w: ManualJournalWorld, draftId: Id<"manualJournalDrafts">, accountingDate: number, currency: string, memo = "Reason for the entry") {
    return {
      orgId: w.orgId, eventType: "MANUAL_JOURNAL_POSTED" as const, sourceType: "manual", sourceId: String(draftId), eventVersion: 1,
      accountingDate, occurredAt: Date.now(), currency, idempotencyKey: `manual_journal_${draftId}`,
      payload: { draftId: String(draftId), memo, lines: lines12500(w).map((l) => ({ ...l })) } as Record<string, unknown>,
    };
  }

  test("RED 9: accountingLedger.post with TODAY's resolved currency is refused when the saved currency differs", async () => {
    const w = await world("c1142_door");
    const { draftId } = await create(w);
    await setOrgCurrency(w, "USD");
    const draft = (await draftOf(w, draftId))!;
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(w.asReviewer.mutation(internal.accountingLedger.post, envelope(w, draftId, draft.accountingDate!, "USD")))).toBe(CHANGED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
  });

  test("RED 9b: accountingLedger.post of a legacy draft with no saved currency is refused as unrecorded", async () => {
    const w = await world("c1142_door_legacy");
    const draftId = await legacyDraft(w, undefined, "legacy_key_9b");
    const draft = (await draftOf(w, draftId))!;
    expect(await codeOf(w.asReviewer.mutation(internal.accountingLedger.post, envelope(w, draftId, draft.accountingDate!, "JOD", draft.memo)))).toBe(UNRECORDED);
    expect(await counts(w)).toMatchObject({ journals: 0, events: 0 });
  });

  test("PIN 10: an envelope in a currency other than the saved one is refused though nothing drifted", async () => {
    const w = await world("c1142_door_env");
    const { draftId } = await create(w);
    const draft = (await draftOf(w, draftId))!;
    await expect(w.asReviewer.mutation(internal.accountingLedger.post, envelope(w, draftId, draft.accountingDate!, "USD"))).rejects.toThrow(/could not be verified/i);
    expect(await counts(w)).toMatchObject({ journals: 0, events: 0 });
  });

  test("RED 10b: an envelope currency that is not EXACTLY the saved JOD (padded or lower-case) is refused and nothing is written", async () => {
    const w = await world("c1142_door_spell");
    const { draftId } = await create(w);
    const draft = (await draftOf(w, draftId))!;
    for (const spelled of [" JOD ", "jod", " jod", "JOD "]) {
      const before = await dbSnapshot(w.t, ALL_TABLES);
      await expect(w.asReviewer.mutation(internal.accountingLedger.post, envelope(w, draftId, draft.accountingDate!, spelled)), spelled).rejects.toThrow(/could not be verified/i);
      expect(await dbSnapshot(w.t, ALL_TABLES), spelled).toEqual(before);
    }
    expect(await counts(w)).toMatchObject({ journals: 0, events: 0, lines: 0 });
  });

  test("PIN 10b: the exact saved currency posts through the internal door, in that currency", async () => {
    const w = await world("c1142_door_exact");
    const { draftId } = await create(w);
    const draft = (await draftOf(w, draftId))!;
    await w.asReviewer.mutation(internal.accountingLedger.post, envelope(w, draftId, draft.accountingDate!, "JOD"));
    const events = await w.t.run((ctx) => ctx.db.query("accountingEvents").collect());
    expect(events.map((e) => e.currency)).toEqual(["JOD"]);
    expect((await counts(w)).journals).toBe(1);
  });

  test("PIN 11 + RED 24b: a draft the internal door already posted settles on its journal after drift, and the settle audit row records the event's currency", async () => {
    const w = await world("c1142_settle");
    const { draftId } = await create(w);
    const draft = (await draftOf(w, draftId))!;
    await w.asReviewer.mutation(internal.accountingLedger.post, envelope(w, draftId, draft.accountingDate!, "JOD"));
    await setOrgCurrency(w, "USD");
    const done = await approve(w, draftId);
    expect(done.journalId).toBeDefined();
    expect((await draftOf(w, draftId))?.status).toBe("POSTED");
    expect((await counts(w)).journals).toBe(1);
    const audit = (await w.t.run((ctx) => ctx.db.query("financialAuditLog").collect()))
      .filter((row) => row.actionType === "POST_MANUAL_JOURNAL" && row.resourceType === "journalEntries");
    expect(audit).toHaveLength(1);
    expect((audit[0].after as { currency?: string }).currency).toBe("JOD");
  });
});

describe("SCRUM-1142 reversal keeps the posted currency", () => {
  test("PIN 15: after the restriction changes, the mirror carries the original currency, scale and swapped amounts", async () => {
    const w = await world("c1142_reversal");
    await restrict(w, 0, "USD");
    const { draftId } = await create(w);
    const { journalId } = await approve(w, draftId);
    await w.asOwner.mutation(api.chartOfAccounts.update, { orgId: w.orgId, accountId: w.manualAccounts[0]._id, currencyRestriction: "AED" });
    const { requestId } = await w.asPoster.mutation(api.manualJournalReversal.requestManualJournalReversal, {
      orgId: w.orgId, journalEntryId: journalId, reversalDate: Date.now(), reason: "Wrong account", idempotencyKey: nextKey("rev1142"),
    });
    const done = await w.asReviewer.mutation(api.manualJournalReversal.approveManualJournalReversal, { orgId: w.orgId, requestId });
    const rows = await w.t.run((ctx) => ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", done.reversalJournalEntryId)).collect());
    expect(rows.map((r) => [r.currency, r.scale, r.debitMinor, r.creditMinor])).toEqual([["USD", 2, 0, 12500], ["USD", 2, 12500, 0]]);
    expect((await w.t.run((ctx) => ctx.db.get(done.reversalJournalEntryId)))?.currency).toBe("USD");
  });
});

describe("SCRUM-1142 the organization currency is locked by a pending manual journal draft", () => {
  const change = (w: ManualJournalWorld, currency: string) => w.asOwner.mutation(api.orgSettings.upsert, { orgId: w.orgId, currency });

  test("PIN 22a: with no draft and no financial row a fresh organization can still change its currency", async () => {
    const w = await world("c1142_lock_free");
    await w.t.run(async (ctx) => { await ctx.db.delete(w.legacyDraftId); });
    await expect(change(w, "USD")).resolves.toBeDefined();
  });

  test("RED 22: a pending draft refuses the change with its own code, and a rejected draft no longer does", async () => {
    const w = await world("c1142_lock");
    await w.t.run(async (ctx) => { await ctx.db.delete(w.legacyDraftId); });
    const { draftId } = await create(w);
    const before = await dbSnapshot(w.t, ALL_TABLES);
    expect(await codeOf(change(w, "USD"))).toBe(LOCKED);
    expect(await dbSnapshot(w.t, ALL_TABLES)).toEqual(before);
    await w.asReviewer.mutation(api.financialAudit.rejectManualJournal, { orgId: w.orgId, draftId, rejectionReason: "Not needed" });
    await expect(change(w, "USD")).resolves.toBeDefined();
  });

  test("RED 22c: a case-only correction of the stored currency is not a change and is not refused by the new lock", async () => {
    const w = await world("c1142_lock_case");
    await w.t.run(async (ctx) => { await ctx.db.delete(w.legacyDraftId); });
    await create(w);
    await setOrgCurrency(w, "jod");
    expect(await readOrgCurrency(w)).toBe("jod");
    await expect(change(w, "JOD")).resolves.toBeDefined();
    // The record claims the stored currency is JOD afterwards: read it back, not just that the call resolved.
    expect(await readOrgCurrency(w)).toBe("JOD");
    expect(await codeOf(change(w, "USD"))).toBe(LOCKED);
  });

  test("RED 22d: the refusal text is true for a draft saved in another currency than the organization's and names the exit", async () => {
    const w = await world("c1142_lock_text");
    await w.t.run(async (ctx) => { await ctx.db.delete(w.legacyDraftId); });
    await restrict(w, 0, "USD");
    await create(w);
    const data = await change(w, "AED").then(() => null, (error: { data?: { code?: string; message?: string } }) => error.data ?? null);
    expect(data?.code).toBe(LOCKED);
    expect(data?.message).toMatch(/waiting for approval/);
    expect(data?.message).toMatch(/saved in the currency they were entered in/);
    expect(data?.message).not.toMatch(/approved or rejected/);
    expect(data?.message).toMatch(/Approving it posts ledger entries/);
    expect(data?.message).toMatch(/only rejecting it makes the change possible/);
    expect(data?.message).toMatch(/finance user other than the person who prepared it must reject it/);
    expect(data?.message).not.toMatch(/current currency/i);
  });

  test("RED 22b: another organization's pending draft does not lock this organization", async () => {
    const w = await world("c1142_lock_tenant");
    await w.t.run(async (ctx) => {
      await ctx.db.delete(w.legacyDraftId);
      const other = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
      await ctx.db.insert("manualJournalDrafts", {
        orgId: other, status: "PENDING_APPROVAL", memo: "Other", lines: lines12500(w), accountingDate: Date.now(),
        idempotencyKey: "other_org_draft", createdBy: w.posterId, createdAt: Date.now(), currency: "JOD",
      });
    });
    await expect(change(w, "USD")).resolves.toBeDefined();
  });
});

describe("SCRUM-1142 audit rows and the pending list carry the saved currency", () => {
  test("RED 24: the create and post audit rows record the currency (filtered by resource type)", async () => {
    const w = await world("c1142_audit");
    await setOrgCurrency(w, "USD");
    const { draftId } = await create(w);
    await approve(w, draftId);
    const rows = await w.t.run((ctx) => ctx.db.query("financialAuditLog").collect());
    const created = rows.filter((r) => r.actionType === "CREATE_MANUAL_JOURNAL_DRAFT" && r.resourceType === "manualJournalDrafts");
    const posted = rows.filter((r) => r.actionType === "POST_MANUAL_JOURNAL" && r.resourceType === "journalEntries");
    expect(created).toHaveLength(1);
    expect(posted).toHaveLength(1);
    expect((created[0].after as { currency?: string }).currency).toBe("USD");
    expect((posted[0].after as { currency?: string }).currency).toBe("USD");
  });

  test("RED 25: listPendingManualJournals returns each draft's currency, and none for a legacy draft", async () => {
    const w = await world("c1142_list");
    await w.t.run(async (ctx) => { await ctx.db.delete(w.legacyDraftId); });
    const { draftId } = await create(w);
    const legacyId = await legacyDraft(w, undefined, "legacy_key_25");
    const list = await w.asReviewer.query(api.financialAudit.listPendingManualJournals, { orgId: w.orgId });
    expect(list.find((d) => d._id === draftId)?.currency).toBe("JOD");
    expect(list.find((d) => d._id === legacyId)).toBeDefined();
    expect(list.find((d) => d._id === legacyId)?.currency).toBeUndefined();
  });
});
