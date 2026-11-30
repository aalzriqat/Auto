import { makeFunctionReference } from "convex/server";
import { vi } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type schema from "../convex/schema";
import { convexTestWithComponents, registerRateLimiter } from "./convexTest";

export { codeOf } from "./prepaidReclassificationFixture";

/**
 * SCRUM-997: one synthetic organisation shaped like the production case. The opening is dated 10 November, carries the
 * margin of the days before the system started inside its Retained Earnings (3100) credit, and ALREADY debits two
 * expense accounts on the opening date (the expenses of those same days). Figures are minor units (1 JOD = 1000).
 */
export type Harness = ReturnType<typeof convexTestWithComponents<typeof schema>>;

export const SALES = 50_000_000;
export const COST = 42_000_000;
export const MARGIN = SALES - COST;
export const OPENING_EXPENSES = 1_974_750;
export const OPENING_RETAINED = MARGIN + OPENING_EXPENSES;
export const NOW = Date.UTC(2026, 10, 20, 12);

export type RequestArgs = { orgId: Id<"organizations">; salesMinor?: number; costMinor?: number; netResultMinor?: number; reason: string };
export type ApproveArgs = {
  orgId: Id<"organizations">; recognitionId: string;
  expectedSalesMinor?: number; expectedCostMinor?: number; expectedNetResultMinor?: number; expectedWindowStart: number; expectedWindowEnd: number;
};
export type Status = "PENDING" | "APPROVED" | "DISMISSED" | "UNDO_PENDING" | "UNDONE";
export type View = { recognitionId: string; status: Status; salesMinor: number | null; costMinor: number | null; netResultMinor: number | null; windowStart: number; windowEnd: number;
  reason: string; requestedByMe: boolean; journalEntryId: string | null;
  undoRequestedByMe: boolean; undoReason: string | null; undoJournalEntryId: string | null };
export type Preview = {
  available: boolean; blockedReason: string | null; openingDate: number | null; windowStart: number | null; windowEnd: number | null;
  openingNetRetainedMinor: number | null; openingExpenseMinor: number | null; recognisedMarginMinor: number | null;
  remainingCeilingMinor: number | null; codeClash: boolean; netResultCodeClash: boolean;
};

const PATH = "openingPreSystemRecognition";
export const requestRecognition = makeFunctionReference<"mutation", RequestArgs, { recognitionId: string }>(`${PATH}:requestRecognition`);
export const dismissRecognition = makeFunctionReference<"mutation", { orgId: Id<"organizations">; recognitionId: string }, null>(`${PATH}:dismissRecognition`);
type Posted = { eventId: Id<"accountingEvents">; journalEntryId: Id<"journalEntries"> };
export const approveRecognition = makeFunctionReference<"mutation", ApproveArgs, Posted>(`${PATH}:approveRecognition`);
const UNDO_PATH = "openingPreSystemUndo";
export type UndoRequestArgs = { orgId: Id<"organizations">; recognitionId: string; reason: string };
export const requestUndo = makeFunctionReference<"mutation", UndoRequestArgs, { recognitionId: string }>(`${UNDO_PATH}:requestUndo`);
export const approveUndo = makeFunctionReference<"mutation", ApproveArgs, Posted>(`${UNDO_PATH}:approveUndo`);
export const dismissUndo = makeFunctionReference<"mutation", { orgId: Id<"organizations">; recognitionId: string }, null>(`${UNDO_PATH}:dismissUndo`);
export const previewRecognition = makeFunctionReference<"query", { orgId: Id<"organizations"> }, Preview>(`${PATH}:previewRecognition`);
export const recognitionStatus = makeFunctionReference<"query", { orgId: Id<"organizations"> }, { pending: View | null; recognised: View[] }>(
  `${PATH}:recognitionStatus`);

const ACCOUNTANT = ["view:finance", "manage:finance", "view:cost_price", "view:reports"];
/** otherOrgOpening: the other organisation also gets its own posted opening (its admin becomes that organisation's owner), so a cross-organisation call cannot be refused merely for having no opening. */
export interface SeedOptions { openingDay?: number; ready?: boolean; provisioned?: boolean; otherOrgOpening?: boolean }

export async function seedPreSystem(t: Harness, options: SeedOptions = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  registerRateLimiter(t);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST SCRUM-997", createdAt: now });
    const otherOrgId = await ctx.db.insert("organizations", { name: "QA TEST SCRUM-997 other", createdAt: now });
    const user = (clerkId: string) => ctx.db.insert("users", { clerkId, email: `${clerkId}@example.test` });
    const ownerId = await user("s997-owner");
    const preparerId = await user("s997-preparer");
    const reviewerId = await user("s997-reviewer");
    const viewerId = await user("s997-viewer");
    const crossOrgAdminId = await user("s997-cross-org-admin");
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
  const owner = as("s997-owner");
  const preparer = as("s997-preparer");
  const reviewer = as("s997-reviewer");
  const viewer = as("s997-viewer");
  const crossOrgAdmin = as("s997-cross-org-admin");
  await owner.mutation(api.chartOfAccounts.initialize, { orgId: ids.orgId });
  if (!options.provisioned) {
    // An organisation that existed before SCRUM-997 has no pre-system accounts: approval must provision them.
    await t.run(async (ctx) => {
      for (const key of ["PRE_SYSTEM_SALES", "PRE_SYSTEM_COST_OF_SALES", "PRE_SYSTEM_NET_RESULT"]) {
        const rows = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", ids.orgId).eq("systemKey", key)).collect();
        for (const row of rows) await ctx.db.delete(row._id);
      }
    });
  }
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
  await owner.mutation(api.accountingCutover.postOpeningBalanceDirect, { orgId: ids.orgId, expectedCurrency: "JOD", asOfDate, lines: [
    { accountId: account("CASH_ON_HAND"), debitMinor: 20_000_000, creditMinor: 0 },
    { accountId: account("RENT_EXPENSE"), debitMinor: 1_000_000, creditMinor: 0 },
    { accountId: account("GENERAL_EXPENSE"), debitMinor: 974_750, creditMinor: 0 },
    { accountId: account("RETAINED_EARNINGS"), debitMinor: 0, creditMinor: OPENING_RETAINED },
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
      { accountId: otherAccount("RETAINED_EARNINGS"), debitMinor: 0, creditMinor: 20_000_000 },
    ] });
  }  const novemberPeriod = periods.find((period) => period.startDate === Date.UTC(2026, 10, 1));
  if (!novemberPeriod) throw new Error("Missing synthetic November period");
  return { t, ...ids, owner, preparer, reviewer, viewer, crossOrgAdmin, account, asOfDate, opening, novemberPeriod,
    windowStart: Date.UTC(2026, 10, 1), windowEnd: Date.UTC(2026, 10, options.openingDay ?? 10) };
}
export type Seed = Awaited<ReturnType<typeof seedPreSystem>>;

export function requestArgs(s: Seed, overrides: Partial<RequestArgs> = {}): RequestArgs {
  return { orgId: s.orgId, salesMinor: SALES, costMinor: COST, reason: "Sales of 1-9 November, before the system started", ...overrides };
}

export function approveArgs(s: Seed, recognitionId: string, overrides: Partial<ApproveArgs> = {}): ApproveArgs {
  return { orgId: s.orgId, recognitionId, expectedSalesMinor: SALES, expectedCostMinor: COST,
    expectedWindowStart: s.windowStart, expectedWindowEnd: s.windowEnd, ...overrides };
}

/** The owner's case: only the deals' net result for the days before the system started, no sales or cost figure. */
export const NET_RESULT = 4_393_700;
export function netRequestArgs(s: Seed, overrides: Partial<RequestArgs> = {}): RequestArgs {
  return { orgId: s.orgId, netResultMinor: NET_RESULT, reason: "Net result of 1-9 November, before the system started", ...overrides };
}
export function netApproveArgs(s: Seed, recognitionId: string, overrides: Partial<ApproveArgs> = {}): ApproveArgs {
  return { orgId: s.orgId, recognitionId, expectedNetResultMinor: NET_RESULT, expectedWindowStart: s.windowStart, expectedWindowEnd: s.windowEnd, ...overrides };
}

/** Request as the preparer, approve as the reviewer. */
export async function recogniseOnce(s: Seed) {
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s));
  const approved = await s.reviewer.mutation(approveRecognition, approveArgs(s, recognitionId));
  return { recognitionId, ...approved };
}

/** Puts the user in a support (impersonation) session on this organisation: every writer must refuse them. */
export async function supportSession(s: Seed, userId: Id<"users">) {
  await s.t.run(async (ctx) => {
    const membership = (await ctx.db.query("memberships").collect()).find((row) => row.orgId === s.orgId && row.userId === userId);
    if (!membership) throw new Error("Missing membership");
    const grantId = await ctx.db.insert("impersonationGrants", { actorUserId: userId, targetUserId: s.ownerId, orgId: s.orgId,
      membershipId: membership._id, reason: "Synthetic support session", grantedAt: Date.now(), expiresAt: Date.now() + 60_000 });
    await ctx.db.patch(membership._id, { impersonationGrantId: grantId });
  });
}

export function undoArgs(s: Seed, recognitionId: string, reason = "Synthetic undo"): UndoRequestArgs {
  return { orgId: s.orgId, recognitionId, reason };
}

/** Recognise (preparer requests, reviewer approves), then request the undo as the reviewer and approve it as the preparer. */
export async function undoOnce(s: Seed, recognitionId: string) {
  await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
  return s.preparer.mutation(approveUndo, approveArgs(s, recognitionId));
}

export async function ledgerCounts(s: Seed) {
  return s.t.run(async (ctx) => ({
    journals: (await ctx.db.query("journalEntries").collect()).length,
    lines: (await ctx.db.query("journalLines").collect()).length,
    events: (await ctx.db.query("accountingEvents").collect()).length,
    rows: (await ctx.db.query("openingPreSystemRecognitions").collect()).length,
  }));
}
