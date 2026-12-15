// @vitest-environment node
/**
 * SCRUM-1057 part 4, seat round 2 (finding 1): the manual journal form resolves the journal currency with a small pure
 * function (components/accounting/manualJournalCurrency.ts). This test pins it to the SERVER: the same accounts and
 * banks go through createManualJournal + approveManualJournal, and the currency the journal was posted in (or the
 * refusal) must be the one the form predicted. It also pins the client's currency scale table to the server's.
 */
import { describe, expect, test } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { supportedCurrencyScale as serverScale } from "../../convex/utils/money";
import { resolveJournalCurrency } from "./manualJournalCurrency";
import { supportedCurrencyScale as clientScale } from "./AccountingTabShared";
import { seedManualJournalWorld } from "../../test-utils/manualJournalPilotFixture";

const MODULE_GLOB = import.meta.glob("../../convex/**/*.*s");
const YEAR = new Date().getUTCFullYear();
const DATE = Date.UTC(YEAR, 0, 10);

let counter = 0;
const nextKey = () => `k1057cur_${(counter += 1)}`;

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  const accounts = await w.asPoster.query(api.chartOfAccounts.list, { orgId: w.orgId });
  const bankControl = accounts.find((a) => a.systemKey === "BANK_ACCOUNT")!;
  const plain = accounts.filter((a) => a.systemKey !== "BANK_ACCOUNT" && a.active).slice(0, 3);
  const restrict = (id: Id<"chartOfAccounts">, currency: string) => w.t.run((ctx) => ctx.db.patch(id, { currencyRestriction: currency }));
  const makeBank = (currency: string) => w.asOwner.mutation(api.bankAccounts.create, {
    orgId: w.orgId, name: `Bank ${currency}`, currency, openingBalanceMinor: 0, openingBalanceDate: Date.now(), isReconciliationTarget: false,
  });
  return { ...w, bankControl, plain, restrict, makeBank };
}
type W = Awaited<ReturnType<typeof world>>;

type Line = { accountId: Id<"chartOfAccounts">; bankAccountId?: Id<"bankAccounts"> };

/** What the server did: the posted journal's currency, or the refusal text. */
async function serverOutcome(w: W, lines: Line[]) {
  const payload = lines.map((l, i) => ({ ...l, debitMinor: i === 0 ? 1_000 : 0, creditMinor: i === 0 ? 0 : 1_000 }));
  try {
    const { draftId } = await w.asPoster.mutation(api.financialAudit.createManualJournal, {
      orgId: w.orgId, memo: "Currency parity", idempotencyKey: nextKey(), accountingDate: DATE, lines: payload,
    });
    const { journalId } = await w.asReviewer.mutation(api.financialAudit.approveManualJournal, { orgId: w.orgId, draftId });
    const journal = await w.t.run((ctx) => ctx.db.get(journalId));
    return { currency: journal!.currency as string };
  } catch (error) {
    return { refusal: String((error as Error).message) };
  }
}

async function clientOutcome(w: W, lines: Line[], banks: Array<{ id: Id<"bankAccounts">; currency: string }>) {
  const accounts = await w.t.run((ctx) => ctx.db.query("chartOfAccounts").collect());
  return resolveJournalCurrency({
    lines: lines.map((l) => ({ accountId: l.accountId, bankAccountId: l.bankAccountId })),
    accountsById: new Map(accounts.map((a) => [a._id as string, a])),
    banksById: new Map(banks.map((b) => [b.id as string, { currency: b.currency }])),
    orgCurrency: "JOD",
  });
}

describe("the form's journal currency equals the server's", () => {
  test("no restriction: the organization currency", async () => {
    const w = await world("cur_none");
    const lines = [{ accountId: w.plain[0]._id }, { accountId: w.plain[1]._id }];
    const server = await serverOutcome(w, lines);
    const client = await clientOutcome(w, lines, []);
    expect(server).toEqual({ currency: "JOD" });
    expect(client).toMatchObject({ ok: true, currency: "JOD", scale: 3 });
  });

  test("a USD-restricted account: USD, scale 2", async () => {
    const w = await world("cur_usd");
    await w.restrict(w.plain[0]._id, "USD");
    const lines = [{ accountId: w.plain[0]._id }, { accountId: w.plain[1]._id }];
    const server = await serverOutcome(w, lines);
    const client = await clientOutcome(w, lines, []);
    expect(server).toEqual({ currency: "USD" });
    expect(client).toMatchObject({ ok: true, currency: "USD", scale: 2 });
  });

  test("a USD bank line sets the currency to USD", async () => {
    const w = await world("cur_bank");
    const bank = await w.makeBank("USD");
    const lines = [{ accountId: w.bankControl._id, bankAccountId: bank }, { accountId: w.plain[1]._id }];
    const server = await serverOutcome(w, lines);
    const client = await clientOutcome(w, lines, [{ id: bank, currency: "USD" }]);
    expect(server).toEqual({ currency: "USD" });
    expect(client).toMatchObject({ ok: true, currency: "USD", scale: 2 });
  });

  test("two restrictions that differ are refused by the server and by the form", async () => {
    const w = await world("cur_mix");
    await w.restrict(w.plain[0]._id, "USD");
    await w.restrict(w.plain[1]._id, "JOD");
    const lines = [{ accountId: w.plain[0]._id }, { accountId: w.plain[1]._id }];
    const server = await serverOutcome(w, lines);
    const client = await clientOutcome(w, lines, []);
    expect(server).toMatchObject({ refusal: expect.stringMatching(/same currency/i) });
    expect(client).toEqual({ ok: false, reason: "MIXED_CURRENCY" });
  });

  test("restrictions that differ only in letter case are different currencies to the server and to the form", async () => {
    const w = await world("cur_case");
    await w.restrict(w.plain[0]._id, "USD");
    await w.restrict(w.plain[1]._id, "usd");
    const lines = [{ accountId: w.plain[0]._id }, { accountId: w.plain[1]._id }];
    const server = await serverOutcome(w, lines);
    const client = await clientOutcome(w, lines, []);
    expect(server).toMatchObject({ refusal: expect.stringMatching(/same currency/i) });
    expect(client).toEqual({ ok: false, reason: "MIXED_CURRENCY" });
  });

  test("a USD bank with a JOD-restricted account is refused by both", async () => {
    const w = await world("cur_bankmix");
    const bank = await w.makeBank("USD");
    await w.restrict(w.plain[1]._id, "JOD");
    const lines = [{ accountId: w.bankControl._id, bankAccountId: bank }, { accountId: w.plain[1]._id }];
    const server = await serverOutcome(w, lines);
    const client = await clientOutcome(w, lines, [{ id: bank, currency: "USD" }]);
    expect(server).toMatchObject({ refusal: expect.stringMatching(/same currency/i) });
    expect(client).toEqual({ ok: false, reason: "MIXED_CURRENCY" });
  });
});

describe("the client's currency scale table equals the server's", () => {
  test.each(["JOD", "KWD", "BHD", "OMR", "USD", "EUR", "GBP", "SAR", "AED", "QAR", "EGP", "JPY", "jod", " USD ", "XXX", "JD", ""])(
    "scale of %j",
    (code) => {
      expect(clientScale(code)).toBe(serverScale(code));
    },
  );
});
