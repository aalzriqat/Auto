import { expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

// NON-PILOT-CERTIFYING: opens a contained door only to drive a real posting path; the pilot refusals are pinned elsewhere.
// SCRUM-1084 (contra-asset half): Accumulated Depreciation 1510 is ASSET with a CREDIT normal
// balance; it must reduce total assets. The lifecycle is contained for the pilot, so this file
// opens the switch exactly like accountingPhase11.test.ts; the postings go through the real
// capitalize and depreciateAssetForMonth paths.
vi.mock("./utils/fixedAssetLifecycleContainment", async (importOriginal) =>
  (await import("../test-utils/fixedAssetLifecycleSwitch")).openFixedAssetLifecycle(await importOriginal()));

async function fixture() {
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.ts"));
  const orgId = await t.run((ctx) => ctx.db.insert("organizations", { name: "QA TEST contra depreciation", createdAt: Date.now() }));
  await t.run((ctx) => ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() }));
  const userId = await t.run((ctx) => ctx.db.insert("users", { clerkId: "contra-dep-owner", email: "owner@example.test", name: "Owner" }));
  const roleId = await t.run((ctx) => ctx.db.insert("roles", { orgId, name: "Owner", permissions: ["view:finance", "manage:finance"], isSystemOwnerRole: true }));
  await t.run((ctx) => ctx.db.insert("memberships", { orgId, userId, roleId }));
  await t.run((ctx) => ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] }));
  const owner = t.withIdentity({ subject: "contra-dep-owner", clerkId: "contra-dep-owner" });
  await owner.mutation(api.chartOfAccounts.initialize, { orgId });
  const year = new Date().getUTCFullYear();
  await owner.mutation(api.accountingPeriods.create, { orgId, startDate: Date.UTC(year, 0, 1),
    endDate: Date.UTC(year, 11, 31, 23, 59, 59, 999), fiscalYear: year, periodNumber: 1 });
  const [period] = await owner.query(api.accountingPeriods.list, { orgId });
  if (!period) throw new Error("Missing synthetic period");
  await owner.mutation(api.accountingPeriods.open, { orgId, periodId: period._id });
  return { t, owner, orgId, userId, year, endDate: period.endDate };
}

test("accumulated depreciation reduces total assets and the sheet stays balanced", async () => {
  const seed = await fixture();
  const sheet = () => seed.owner.query(api.accountingReports.balanceSheet, { orgId: seed.orgId, asOfDate: seed.endDate });
  const assetId = await seed.owner.mutation(api.fixedAssets.capitalize, {
    idempotencyKey: "contra-dep-capitalize", orgId: seed.orgId, name: "Synthetic van",
    purchaseDate: Date.UTC(seed.year, 0, 1), costMinor: 1_200_000, usefulLifeMonths: 12, paymentMethod: "CASH",
  });
  const ledger = await seed.t.run(async (ctx) => ({ journals: await ctx.db.query("journalEntries").collect(), lines: await ctx.db.query("journalLines").collect() }));
  expect(ledger.journals).toHaveLength(1);
  // Control: capitalising (Dr fixed assets, Cr cash) moves value between two assets and balances.
  const capitalised = await sheet();
  expect(capitalised.assetRows.find((row) => row.code === "1500")?.netMinor).toBe(1_200_000);
  expect(capitalised).toMatchObject({ totalAssets: 0, isBalanced: true });

  const posted = await seed.t.mutation(internal.fixedAssets.depreciateAssetForMonth, {
    orgId: seed.orgId, assetId, yearMonth: `${seed.year}-01`, occurredAt: Date.UTC(seed.year, 0, 15, 12), systemActorId: seed.userId,
  });
  expect(posted.posted).toBe(true);
  const bs = await sheet();
  // Cost 1,200,000 less cash paid 1,200,000 less accumulated depreciation 100,000 (Dr expense / Cr 1510):
  // the contra balance reduces assets and net income falls by the expense.
  expect(bs.assetRows.find((row) => row.code === "1500")?.netMinor).toBe(1_200_000);
  expect(bs.totalAssets).toBe(-100_000);
  expect(bs.netIncomeMinor).toBe(-100_000);
  expect(bs.isBalanced).toBe(true);
  expect(bs.assetRows.find((row) => row.code === "1510")?.netMinor).toBe(100_000);
});

test("SCRUM-1086: Accumulated Depreciation is flagged contra in assets and the cost row is not", async () => {
  const seed = await fixture();
  const assetId = await seed.owner.mutation(api.fixedAssets.capitalize, {
    idempotencyKey: "contra-flag-capitalize", orgId: seed.orgId, name: "Synthetic van",
    purchaseDate: Date.UTC(seed.year, 0, 1), costMinor: 1_200_000, usefulLifeMonths: 12, paymentMethod: "CASH",
  });
  await seed.t.mutation(internal.fixedAssets.depreciateAssetForMonth, {
    orgId: seed.orgId, assetId, yearMonth: `${seed.year}-01`, occurredAt: Date.UTC(seed.year, 0, 15, 12), systemActorId: seed.userId,
  });
  const bs = await seed.owner.query(api.accountingReports.balanceSheet, { orgId: seed.orgId, asOfDate: seed.endDate });
  expect(bs.assetRows.find((row) => row.code === "1510")?.isContra).toBe(true);
  expect(bs.assetRows.find((row) => row.code === "1500")?.isContra).toBe(false);
  expect(bs.totalAssets).toBe(-100_000);
});
