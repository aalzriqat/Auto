import { makeFunctionReference } from "convex/server";
import { vi } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type schema from "../convex/schema";
import { convexTestWithComponents, registerRateLimiter } from "./convexTest";

export { codeOf } from "./prepaidReclassificationFixture";

/**
 * SCRUM-1054: one synthetic organisation shaped like the production case. A posted opening dated 10 November debits
 * General Expense (6300) 1,666,750 minor units (1 JOD = 1000) and Rent Expense 300,000, and credits Retained Earnings and
 * Sales Tax Payable. Two items inside the 6300 debit are the corrections the owner attested (218,200 and 182,500).
 */
export type Harness = ReturnType<typeof convexTestWithComponents<typeof schema>>;

export const GENERAL_DEBIT = 1_666_750;
export const RENT_DEBIT = 300_000;
export const FIRST_ITEM = 218_200;
export const SECOND_ITEM = 182_500;
export const NOW = Date.UTC(2026, 10, 20, 12);

export type RequestArgs = { orgId: Id<"organizations">; title: string; amountMinor: number; expenseSystemKey: string; termMonths: number };
export type ApproveArgs = {
  orgId: Id<"organizations">; correctionId: string; expectedTitle: string; expectedAmountMinor: number; expectedExpenseSystemKey: string; expectedTermMonths: number;
};
type Status = "PENDING" | "APPROVED" | "DISMISSED";
export type View = { correctionId: string; status: Status; title: string; amountMinor: number; expenseSystemKey: string; termMonths: number;
  startYearMonth: string; requestedByMe: boolean; journalEntryId: string | null; scheduleId: string | null };
export type Preview = {
  available: boolean; blockedReason: string | null; openingDate: number | null; startYearMonth: string | null;
  expenseAccountCode: string | null; openingDebitMinor: number | null; approvedMinor: number | null; remainingCeilingMinor: number | null;
  journalLines: { accountCode: string; debitMinor: number; creditMinor: number }[]; monthlyAmountsMinor: number[];
};
export type Approved = { eventId: Id<"accountingEvents">; journalEntryId: Id<"journalEntries">; scheduleId: Id<"prepaidExpenseSchedules"> };

const PATH = "openingExpenseToPrepaid";
export const requestCorrection = makeFunctionReference<"mutation", RequestArgs, { correctionId: string }>(`${PATH}:requestCorrection`);
export const dismissCorrection = makeFunctionReference<"mutation", { orgId: Id<"organizations">; correctionId: string }, null>(`${PATH}:dismissCorrection`);
export const approveCorrection = makeFunctionReference<"mutation", ApproveArgs, Approved>(`${PATH}:approveCorrection`);
export const previewCorrection = makeFunctionReference<"query", { orgId: Id<"organizations">; amountMinor: number; expenseSystemKey: string; termMonths: number }, Preview>(
  `${PATH}:previewCorrection`);
export const correctionStatus = makeFunctionReference<"query", { orgId: Id<"organizations"> }, { pending: View | null; approved: View[] }>(`${PATH}:correctionStatus`);

const ACCOUNTANT = ["view:finance", "manage:finance", "view:cost_price", "view:reports"];
/** otherOrgOpening: the other organisation also gets its own posted opening, so a cross-organisation call cannot be refused merely for having none. */
export interface SeedOptions { openingDay?: number; ready?: boolean; otherOrgOpening?: boolean; generalCredit?: number }

export async function seedExpenseToPrepaid(t: Harness, options: SeedOptions = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  registerRateLimiter(t);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST SCRUM-1054", createdAt: now });
    const otherOrgId = await ctx.db.insert("organizations", { name: "QA TEST SCRUM-1054 other", createdAt: now });
    const user = (clerkId: string) => ctx.db.insert("users", { clerkId, email: `${clerkId}@example.test` });
    const ownerId = await user("s1054-owner");
    const preparerId = await user("s1054-preparer");
    const reviewerId = await user("s1054-reviewer");
    const viewerId = await user("s1054-viewer");
    const crossOrgAdminId = await user("s1054-cross-org-admin");
    const ownerRole = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    const accountantRole = await ctx.db.insert("roles", { orgId, name: "ACCOUNTANT", permissions: ACCOUNTANT });
    const viewerRole = await ctx.db.insert("roles", { orgId, name: "VIEWER", permissions: ["view:finance", "view:cost_price"] });
    const otherRole = await ctx.db.insert("roles", { orgId: otherOrgId, name: "ACCOUNTANT", permissions: ACCOUNTANT });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: ownerRole });
    await ctx.db.insert("memberships", { orgId, userId: preparerId, roleId: accountantRole });
    await ctx.db.insert("memberships", { orgId, userId: reviewerId, roleId: accountantRole });
    await ctx.db.insert("memberships", { orgId, userId: viewerId, roleId: viewerRole });
    await ctx.db.insert("memberships", { orgId: otherOrgId, userId: crossOrgAdminId, roleId: otherRole });
    for (const orgKey of [orgId, otherOrgId]) {
      await ctx.db.insert("subscriptions", { orgId: orgKey, plan: "professional", status: "active", createdAt: now, updatedAt: now });
      await ctx.db.insert("orgSettings", { orgId: orgKey, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    }
    // READY is certified before any journal exists, so every line this fixture writes is flagged by the real trigger.
    if (options.ready) await ctx.db.insert("journalReportEligibility", { orgId, phase: "READY", cursor: null });
    return { orgId, otherOrgId, ownerId, preparerId, reviewerId, viewerId, crossOrgAdminId };
  });
  const as = (subject: string) => t.withIdentity({ subject });
  const owner = as("s1054-owner");
  const preparer = as("s1054-preparer");
  const reviewer = as("s1054-reviewer");
  const viewer = as("s1054-viewer");
  const crossOrgAdmin = as("s1054-cross-org-admin");
  await owner.mutation(api.chartOfAccounts.initialize, { orgId: ids.orgId });
  const bounds = [[Date.UTC(2026, 0, 1), Date.UTC(2026, 9, 31, 23, 59, 59, 999)], [Date.UTC(2026, 10, 1), Date.UTC(2027, 11, 31, 23, 59, 59, 999)]];
  for (const [index, [startDate, endDate]] of bounds.entries()) {
    await owner.mutation(api.accountingPeriods.create, { orgId: ids.orgId, startDate, endDate, fiscalYear: 2026, periodNumber: index + 1 });
  }
  const periods = await owner.query(api.accountingPeriods.list, { orgId: ids.orgId });
  for (const row of periods) await owner.mutation(api.accountingPeriods.open, { orgId: ids.orgId, periodId: row._id });
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId: ids.orgId, activeOnly: true });
  const account = (key: string) => {
    const row = accounts.find((candidate) => candidate.systemKey === key);
    if (!row) throw new Error(`Missing system account ${key}`);
    return row._id;
  };
  const asOfDate = Date.UTC(2026, 10, options.openingDay ?? 10);
  const retained = 20_000_000 + GENERAL_DEBIT + RENT_DEBIT - 12_000_000;
  await owner.mutation(api.accountingCutover.postOpeningBalanceDirect, { orgId: ids.orgId, expectedCurrency: "JOD", asOfDate, lines: [
    { accountId: account("CASH_ON_HAND"), debitMinor: 20_000_000, creditMinor: 0 },
    { accountId: account("GENERAL_EXPENSE"), debitMinor: GENERAL_DEBIT + (options.generalCredit ?? 0), creditMinor: 0 },
    ...(options.generalCredit ? [{ accountId: account("GENERAL_EXPENSE"), debitMinor: 0, creditMinor: options.generalCredit }] : []),
    { accountId: account("RENT_EXPENSE"), debitMinor: RENT_DEBIT, creditMinor: 0 },
    { accountId: account("RETAINED_EARNINGS"), debitMinor: 0, creditMinor: retained },
    { accountId: account("SALES_TAX_PAYABLE"), debitMinor: 0, creditMinor: 12_000_000 },
  ] });
  const opening = await t.run((ctx) => ctx.db.query("openingBalanceDrafts").unique());
  if (!opening) throw new Error("Missing synthetic posted opening");
  if (options.otherOrgOpening) {
    await t.run(async (ctx) => {
      const role = (await ctx.db.query("roles").collect()).find((row) => row.orgId === ids.otherOrgId);
      if (role) await ctx.db.patch(role._id, { isSystemOwnerRole: true });
    });
    await crossOrgAdmin.mutation(api.chartOfAccounts.initialize, { orgId: ids.otherOrgId });
    const otherPeriod = await crossOrgAdmin.mutation(api.accountingPeriods.create, { orgId: ids.otherOrgId, startDate: Date.UTC(2026, 10, 1),
      endDate: Date.UTC(2027, 11, 31, 23, 59, 59, 999), fiscalYear: 2026, periodNumber: 1 });
    await crossOrgAdmin.mutation(api.accountingPeriods.open, { orgId: ids.otherOrgId, periodId: otherPeriod });
    const otherAccounts = await crossOrgAdmin.query(api.chartOfAccounts.list, { orgId: ids.otherOrgId, activeOnly: true });
    const otherAccount = (key: string) => {
      const row = otherAccounts.find((candidate) => candidate.systemKey === key);
      if (!row) throw new Error(`Missing other-organisation system account ${key}`);
      return row._id;
    };
    await crossOrgAdmin.mutation(api.accountingCutover.postOpeningBalanceDirect, { orgId: ids.otherOrgId, expectedCurrency: "JOD", asOfDate, lines: [
      { accountId: otherAccount("CASH_ON_HAND"), debitMinor: 20_000_000, creditMinor: 0 },
      { accountId: otherAccount("GENERAL_EXPENSE"), debitMinor: GENERAL_DEBIT, creditMinor: 0 },
      { accountId: otherAccount("RETAINED_EARNINGS"), debitMinor: 0, creditMinor: 20_000_000 + GENERAL_DEBIT },
    ] });
  }
  const novemberPeriod = periods.find((period) => period.startDate === Date.UTC(2026, 10, 1));
  if (!novemberPeriod) throw new Error("Missing synthetic November period");
  return { t, ...ids, owner, preparer, reviewer, viewer, crossOrgAdmin, account, asOfDate, opening, novemberPeriod };
}
export type Seed = Awaited<ReturnType<typeof seedExpenseToPrepaid>>;

export function requestArgs(s: Seed, overrides: Partial<RequestArgs> = {}): RequestArgs {
  return { orgId: s.orgId, title: "Annual insurance paid in October", amountMinor: FIRST_ITEM, expenseSystemKey: "GENERAL_EXPENSE", termMonths: 6, ...overrides };
}

export function approveArgs(s: Seed, correctionId: string, overrides: Partial<ApproveArgs> = {}): ApproveArgs {
  return { orgId: s.orgId, correctionId, expectedTitle: "Annual insurance paid in October", expectedAmountMinor: FIRST_ITEM,
    expectedExpenseSystemKey: "GENERAL_EXPENSE", expectedTermMonths: 6, ...overrides };
}

/** Request as the preparer, approve as the reviewer. `overrides` change the request and the figures the approver confirms. */
export async function correctOnce(s: Seed, overrides: Partial<RequestArgs> = {}) {
  const args = requestArgs(s, overrides);
  const { correctionId } = await s.preparer.mutation(requestCorrection, args);
  const approved = await s.reviewer.mutation(approveCorrection, approveArgs(s, correctionId, {
    expectedTitle: args.title, expectedAmountMinor: args.amountMinor, expectedExpenseSystemKey: args.expenseSystemKey, expectedTermMonths: args.termMonths }));
  return { correctionId, ...approved };
}

export async function ledgerCounts(s: Seed) {
  return s.t.run(async (ctx) => ({
    journals: (await ctx.db.query("journalEntries").collect()).length,
    lines: (await ctx.db.query("journalLines").collect()).length,
    events: (await ctx.db.query("accountingEvents").collect()).length,
    schedules: (await ctx.db.query("prepaidExpenseSchedules").collect()).length,
    rows: (await ctx.db.query("openingExpensePrepaidCorrections").collect()).length,
  }));
}

/** The journal as (account code, debit, credit, date), sorted by code. */
export async function journalOf(s: Seed, journalEntryId: Id<"journalEntries">) {
  return s.t.run(async (ctx) => {
    const entry = await ctx.db.get(journalEntryId);
    const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", journalEntryId)).collect();
    const detailed = [];
    for (const line of lines) detailed.push({ code: String((await ctx.db.get(line.accountId))?.code), debitMinor: line.debitMinor, creditMinor: line.creditMinor, accountingDate: line.accountingDate });
    return { entry, lines: detailed.sort((a, b) => a.code.localeCompare(b.code)) };
  });
}

export async function supportSession(s: Seed, userId: Seed["reviewerId"]) {
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((row) => row.orgId === s.orgId && row.userId === userId);
    if (!membership) throw new Error("Missing membership");
    const grantId = await ctx.db.insert("impersonationGrants", { actorUserId: userId, targetUserId: s.ownerId, orgId: s.orgId,
      membershipId: membership._id, reason: "Synthetic support session", grantedAt: Date.now(), expiresAt: Date.now() + 60_000 });
    await ctx.db.patch(membership._id, { impersonationGrantId: grantId });
  });
}
