import { expect, test, vi } from "vitest";
import { convexTestWithComponents, registerRateLimiter } from "../test-utils/convexTest";
import { api } from "./_generated/api";
import schema from "./schema";
import { withFrozenScheduler, settleScheduledOnly } from "../test-utils/outboxWork";

// NON-PILOT-CERTIFYING: opens a contained door only to drive a real posting path; the pilot refusals are pinned elsewhere.
// SCRUM-1084: the balance sheet must reduce its own section by a contra account
// (Partner Drawings 3300 = EQUITY/DEBIT, Accumulated Depreciation 1510 = ASSET/CREDIT).
// Invariant: assets = liabilities + equity + net income at every date.
// Dormant, non-pilot capability: only the deployment switch is overridden (as in
// openingAllocatedPartners.test.ts); the draw itself goes through the real posting path.
vi.mock("./utils/partnerDistributionContainment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils/partnerDistributionContainment")>()),
  PARTNER_PROFIT_DISTRIBUTION_PILOT_DISABLED: false,
}));

async function fixture() {
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"));
  registerRateLimiter(t);
  const orgId = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST contra sign", createdAt: Date.now() });
    const userId = await ctx.db.insert("users", { clerkId: "contra-owner", email: "owner@example.test" });
    const roleId = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    await ctx.db.insert("memberships", { orgId, userId, roleId });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    return orgId;
  });
  const owner = t.withIdentity({ subject: "contra-owner" });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  const asOfDate = Date.UTC(year, 0, 1);
  await owner.mutation(api.accountingPeriods.create, { orgId, startDate: asOfDate,
    endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1 });
  const [period] = await owner.query(api.accountingPeriods.list, { orgId });
  if (!period) throw new Error("Missing synthetic period");
  await owner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
  const accounts = await owner.query(api.chartOfAccounts.list, { orgId, activeOnly: true });
  const byKey = (key: string) => {
    const found = accounts.find((account) => account.systemKey === key);
    if (!found) throw new Error(`Missing synthetic account ${key}`);
    return found;
  };
  return { t, owner, orgId, asOfDate, endDate: period.endDate, byKey };
}

type Seed = Awaited<ReturnType<typeof fixture>>;

const sheet = (seed: Seed) => seed.owner.query(api.accountingReports.balanceSheet, { orgId: seed.orgId, asOfDate: seed.endDate });

async function openWithPartnerCapital(seed: Seed) {
  const partnerId = await seed.owner.mutation(api.partnerEquity.add, { orgId: seed.orgId, partnerName: "Synthetic partner", idempotencyKey: "contra-partner" });
  const cash = seed.byKey("CASH_ON_HAND");
  const capital = seed.byKey("PARTNER_CAPITAL");
  await seed.owner.mutation(api.accountingCutover.postOpeningBalanceDirect, {
    orgId: seed.orgId, expectedCurrency: "JOD", asOfDate: seed.asOfDate,
    lines: [{ accountId: cash._id, debitMinor: 300_000, creditMinor: 0 },
      { accountId: capital._id, debitMinor: 0, creditMinor: 300_000 }],
    allocations: [{ kind: "PARTNER_CAPITAL" as const, rowKey: "base", accountId: capital._id, partnerId, amountMinor: 300_000 }],
  });
  return partnerId;
}

test("control: the opening ledger balances before any contra posting", async () => {
  const seed = await fixture();
  await openWithPartnerCapital(seed);
  expect(await sheet(seed)).toMatchObject({ totalAssets: 300_000, totalEquity: 300_000, netIncomeMinor: 0, isBalanced: true });
});

test("a partner draw reduces equity by the draw and the sheet stays balanced", async () => {
  await withFrozenScheduler(async () => {
    const seed = await fixture();
    const partnerId = await openWithPartnerCapital(seed);
    await seed.owner.mutation(api.partnerEquity.recordEquityMovement, {
      orgId: seed.orgId, partnerId, type: "DRAW", amountMinor: 100_000, paymentMethod: "CASH",
      occurredAt: seed.asOfDate, idempotencyKey: "contra-draw",
    });
    await settleScheduledOnly(seed.t, seed.orgId);
    const bs = await sheet(seed);
    expect(bs.totalAssets).toBe(200_000);
    expect(bs.totalEquity).toBe(200_000);
    expect(bs.isBalanced).toBe(true);
    // The displayed contra line carries its own-side balance (a debit balance), so the
    // line and the section total stay reconcilable by sign.
    expect(bs.equityRows.find((row) => row.code === "3300")?.netMinor).toBe(100_000);
  });
});
