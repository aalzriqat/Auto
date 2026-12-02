// @vitest-environment node
// SCRUM-1083: account 1910 "November 2026 Close Difference" is created by the one-time door from a definition kept in
// the one-time module. It is NOT in DEFAULT_CHART, so no other organisation receives it, and it is created with the same
// system-key / code-clash / inactive checks as ensureSystemAccount.
import { expect, test } from "vitest";
import { convexTestWithComponents, registerRateLimiter } from "../test-utils/convexTest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { ensureCloseDifferenceAccount } from "./accounting/chartAccountsProvision";
import { CLOSE_DIFFERENCE_CODE, CLOSE_DIFFERENCE_DEF, CLOSE_DIFFERENCE_KEY } from "./utils/closeDifferenceChart";
import { DEFAULT_CHART, SYSTEM_KEYS } from "./utils/defaultChart";

async function setup() {
  await import("./accountingOutbox");
  const t = convexTestWithComponents(schema, import.meta.glob("./**/*.*s"));
  registerRateLimiter(t);
  const ids = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name: "QA TEST 1083 chart", createdAt: Date.now() });
    const ownerId = await ctx.db.insert("users", { clerkId: "c1083-owner", email: "c1083@example.test" });
    const role = await ctx.db.insert("roles", { orgId, name: "OWNER", isSystemOwnerRole: true, permissions: [] });
    await ctx.db.insert("memberships", { orgId, userId: ownerId, roleId: role });
    await ctx.db.insert("subscriptions", { orgId, plan: "professional", status: "active", createdAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.insert("orgSettings", { orgId, currency: "JOD", currencySymbol: "JD", enabledPaymentTypes: ["CASH"] });
    return { orgId, ownerId };
  });
  await t.withIdentity({ subject: "c1083-owner" }).mutation(api.chartOfAccounts.initialize, { orgId: ids.orgId });
  return { t, ...ids };
}
const ensure = (s: Awaited<ReturnType<typeof setup>>) =>
  s.t.run((ctx) => ensureCloseDifferenceAccount(ctx, s.orgId, s.ownerId));
const rowsOn = (s: Awaited<ReturnType<typeof setup>>, code: string) =>
  s.t.run(async (ctx) => (await ctx.db.query("chartOfAccounts").withIndex("by_org_code", (q) => q.eq("orgId", s.orgId).eq("code", code)).collect()));

test("the definition is account 1910, an asset with a debit balance, no manual posting, and is not in the default chart", () => {
  expect(CLOSE_DIFFERENCE_CODE).toBe("1910");
  expect(SYSTEM_KEYS.UNEXPLAINED_CLOSE_DIFFERENCE).toBe(CLOSE_DIFFERENCE_KEY);
  expect(CLOSE_DIFFERENCE_DEF).toMatchObject({
    code: "1910", type: "ASSET", normalBalance: "DEBIT", isControlAccount: false, allowManualPosting: false,
    name: "November 2026 Close Difference (Unexplained, Owner-Approved)",
    nameAr: "فرق إقفال نوفمبر 2026 (غير مفسّر، بموافقة المالك)", systemKey: "UNEXPLAINED_CLOSE_DIFFERENCE",
  });
  expect(DEFAULT_CHART.some((row) => row.code === "1910" || row.systemKey === CLOSE_DIFFERENCE_KEY)).toBe(false);
});

test("a freshly initialised organisation does not receive 1910; the door creates it once", async () => {
  const s = await setup();
  expect(await rowsOn(s, "1910")).toHaveLength(0);
  expect(await ensure(s)).toBe("CREATED");
  const [row] = await rowsOn(s, "1910");
  expect(row).toMatchObject({ systemKey: "UNEXPLAINED_CLOSE_DIFFERENCE", type: "ASSET", normalBalance: "DEBIT", allowManualPosting: false, active: true, isControlAccount: false });
  expect(await ensure(s)).toBe("ALREADY_ACTIVE");
  expect(await rowsOn(s, "1910")).toHaveLength(1);
});

test("a custom account already on code 1910 refuses the creation and creates nothing", async () => {
  const s = await setup();
  const custom = await s.t.run(async (ctx) => await ctx.db.insert("chartOfAccounts", {
    orgId: s.orgId, code: "1910", name: "Custom", nameAr: "مخصص", type: "ASSET", normalBalance: "DEBIT", isControlAccount: false,
    allowManualPosting: true, active: true, createdAt: 1, createdBy: s.ownerId, updatedAt: 1, updatedBy: s.ownerId,
  }));
  await expect(ensure(s)).rejects.toThrow(/explicit mapping decision|conflict/);
  const rows = await rowsOn(s, "1910");
  expect(rows.map((row) => row._id)).toEqual([custom as Id<"chartOfAccounts">]);
});

test("a different system account on code 1910 refuses the creation", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => { await ctx.db.insert("chartOfAccounts", {
    orgId: s.orgId, code: "1910", name: "Other", nameAr: "آخر", type: "ASSET", normalBalance: "DEBIT", isControlAccount: false,
    allowManualPosting: false, active: true, systemKey: "CASH_OVER_SHORT", createdAt: 1, createdBy: s.ownerId, updatedAt: 1, updatedBy: s.ownerId,
  }); });
  await expect(ensure(s)).rejects.toThrow(/conflict/);
});

test("the system key mapped only to an inactive account refuses", async () => {
  const s = await setup();
  expect(await ensure(s)).toBe("CREATED");
  await s.t.run(async (ctx) => {
    const [row] = await ctx.db.query("chartOfAccounts").withIndex("by_org_code", (q) => q.eq("orgId", s.orgId).eq("code", "1910")).collect();
    await ctx.db.patch(row._id, { active: false });
  });
  await expect(ensure(s)).rejects.toThrow(/inactive/);
});

test("a code clash with the wrong shape is refused with the shape named", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => { await ctx.db.insert("chartOfAccounts", {
    orgId: s.orgId, code: "1910", name: "Liab", nameAr: "ل", type: "LIABILITY", normalBalance: "CREDIT", isControlAccount: false,
    allowManualPosting: true, active: true, createdAt: 1, createdBy: s.ownerId, updatedAt: 1, updatedBy: s.ownerId,
  }); });
  await expect(ensure(s)).rejects.toThrow(/LIABILITY\/CREDIT/);
});
