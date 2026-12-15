/**
 * SCRUM-1143 (blocker of SCRUM-1057 part 4b): the journal screen reads the organization's currency through
 * manualJournalCurrency.getManualJournalOrgCurrency, not through dashboard.todayForRole (which also scans receivables
 * and cheques). The value is the one rule the server uses for an unrestricted manual journal
 * (resolveManualJournalDefaultCurrency, shared with resolveManualJournalCurrency), guarded by VIEW_FINANCE.
 */
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { resolveManualJournalCurrency } from "./utils/manualJournalValidation";
import { seedManualJournalWorld } from "../test-utils/manualJournalPilotFixture";

const MODULE_GLOB = import.meta.glob("./**/*.*s");

async function world(tag: string) {
  const w = await seedManualJournalWorld(MODULE_GLOB, tag);
  return { ...w, a: w.manualAccounts[0], b: w.manualAccounts[1] };
}
type W = Awaited<ReturnType<typeof world>>;

const read = (w: W, as: "asPoster" | "asReviewer" | "asSales" = "asReviewer", orgId?: Id<"organizations">) =>
  w[as].query(api.manualJournalCurrency.getManualJournalOrgCurrency, { orgId: orgId ?? w.orgId });

async function setCurrency(w: W, currency: string | null) {
  await w.t.run(async (ctx) => {
    const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", w.orgId)).unique();
    if (!row) throw new Error("fixture has no settings row");
    if (currency === null) await ctx.db.delete(row._id);
    else await ctx.db.patch(row._id, { currency });
  });
}

/** What the server resolves for an unrestricted journal of this organization (the create / approve path). */
function serverCurrency(w: W): Promise<string> {
  return w.t.run(async (ctx) => {
    const lines = [
      { accountId: w.a._id, debitMinor: 100, creditMinor: 0 },
      { accountId: w.b._id, debitMinor: 0, creditMinor: 100 },
    ];
    return (await resolveManualJournalCurrency(ctx, w.orgId, lines)).currency;
  });
}

describe("SCRUM-1143: getManualJournalOrgCurrency", () => {
  test("an organization with a USD settings row returns USD", async () => {
    const w = await world("c1143_usd");
    await setCurrency(w, "USD");
    expect(await read(w)).toBe("USD");
  });

  test("an organization with no settings row returns JOD", async () => {
    const w = await world("c1143_none");
    await setCurrency(w, null);
    expect(await read(w)).toBe("JOD");
  });

  test("a member without view:finance is refused", async () => {
    const w = await world("c1143_perm");
    await expect(read(w, "asSales")).rejects.toThrow(/FORBIDDEN/);
  });

  test("a finance member of another organization is refused", async () => {
    const w = await world("c1143_tenant");
    const otherOrg = await w.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Other org", createdAt: Date.now() });
      const roleId = await ctx.db.insert("roles", { orgId, name: "Finance", permissions: ["manage:finance", "view:finance"] });
      const userId = await ctx.db.insert("users", { clerkId: "c1143_tenant_outsider", email: "outsider@example.com", name: "Outsider" });
      await ctx.db.insert("memberships", { orgId, userId, roleId });
      return orgId;
    });
    const outsider = w.t.withIdentity({ subject: "c1143_tenant_outsider", clerkId: "c1143_tenant_outsider" });
    // Their own organization is readable; mine is not.
    await expect(outsider.query(api.manualJournalCurrency.getManualJournalOrgCurrency, { orgId: otherOrg })).resolves.toBe("JOD");
    await expect(outsider.query(api.manualJournalCurrency.getManualJournalOrgCurrency, { orgId: w.orgId })).rejects.toThrow(/UNAUTHORIZED/);
  });

  test("a view-only finance reader (view:finance, not manage:finance) reads the currency", async () => {
    const w = await world("c1143_viewonly");
    await setCurrency(w, "USD");
    await w.t.run(async (ctx) => {
      const roleId = await ctx.db.insert("roles", { orgId: w.orgId, name: "FinanceViewer", permissions: ["view:finance"] });
      const userId = await ctx.db.insert("users", { clerkId: "c1143_viewonly_reader", email: "viewer@example.com", name: "Viewer" });
      await ctx.db.insert("memberships", { orgId: w.orgId, userId, roleId });
    });
    const viewer = w.t.withIdentity({ subject: "c1143_viewonly_reader", clerkId: "c1143_viewonly_reader" });
    await expect(viewer.query(api.manualJournalCurrency.getManualJournalOrgCurrency, { orgId: w.orgId })).resolves.toBe("USD");
  });

  test("each organization reads its own settings row (A is USD, B is AED, no shared default)", async () => {
    const w = await world("c1143_select");
    await setCurrency(w, "USD");
    const orgB = await w.t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Org B", createdAt: Date.now() });
      await ctx.db.insert("orgSettings", { orgId, currency: "AED", currencySymbol: "AED", enabledPaymentTypes: ["CASH"] });
      const roleId = await ctx.db.insert("roles", { orgId, name: "Finance", permissions: ["view:finance"] });
      const userId = await ctx.db.insert("users", { clerkId: "c1143_select_b", email: "b@example.com", name: "B reader" });
      await ctx.db.insert("memberships", { orgId, userId, roleId });
      return orgId;
    });
    const readerB = w.t.withIdentity({ subject: "c1143_select_b", clerkId: "c1143_select_b" });
    expect(await read(w)).toBe("USD");
    await expect(readerB.query(api.manualJournalCurrency.getManualJournalOrgCurrency, { orgId: orgB })).resolves.toBe("AED");
  });

  test("parity: the screen's value equals what the server resolves for an unrestricted journal", async () => {
    const w = await world("c1143_parity");
    for (const currency of ["JOD", "USD", "AED", null] as const) {
      await setCurrency(w, currency); // null (no row) last: it deletes the row
      expect(await read(w)).toBe(await serverCurrency(w));
    }
  });
});
