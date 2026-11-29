/**
 * SCRUM-778, owner ruling SCRUM-760 c23812 #6 (2026-10-28): unset means
 * MANUAL. Automatic accrual requires explicit AUTO opt-in. Historical amounts
 * are preserved; manager-authorized amounts still reach journals and payroll.
 * Part 1 of 3: completion, recalculation, manager entry, historical rows.
 */
import { describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import { effectiveCommissionMode } from "./utils/commissionMode";
import { dbSnapshot } from "../test-utils/dbSnapshot";
import { makeSeedDealer } from "../test-utils/commissionDefaultModeFixture";

vi.mock("./rateLimit", () => ({
  rateLimiter: {
    limit: vi.fn().mockResolvedValue({ ok: true }),
    check: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
  },
  checkTenantWriteLimit: vi.fn().mockResolvedValue({ ok: true, retryAfter: 0 }),
}));

// RT11-DOORS: historical lifecycle mechanics with the pilot doors explicitly open.
// Shipped-state refusals and controls live in rt11DoorContainment.test.ts.
vi.mock("./utils/rt11DoorContainment", async (importOriginal) =>
  (await import("../test-utils/rt11DoorSwitches")).openRt11Doors(
    await importOriginal<typeof import("./utils/rt11DoorContainment")>()
  ));

const seedDealer = makeSeedDealer(import.meta.glob("./**/*.*s"));
describe("SCRUM-778: an unset commission mode means MANUAL", () => {
  test("the shared resolver reads an unset mode as MANUAL and keeps explicit modes", () => {
    expect(effectiveCommissionMode(null)).toBe("MANUAL");
    expect(effectiveCommissionMode(undefined)).toBe("MANUAL");
    expect(effectiveCommissionMode({})).toBe("MANUAL");
    expect(effectiveCommissionMode({ commissionMode: "AUTO_MEMBER" })).toBe("AUTO_MEMBER");
    expect(effectiveCommissionMode({ commissionMode: "AUTO_TIERS" })).toBe("AUTO_TIERS");
    expect(effectiveCommissionMode({ commissionMode: "MANUAL" })).toBe("MANUAL");
  });

  test("completing a sale with no mode stored accrues no automatic commission", async () => {
    const d = await seedDealer("unset");
    const saleId = await d.completeSale();
    const sale = await d.t.run((ctx) => ctx.db.get(saleId));
    expect(sale?.status).toBe("COMPLETED");
    expect(sale?.commissionAmount).toBeUndefined();
    expect(await d.commissionPayableMinor()).toBe(0);
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("MANUAL");
    const row = await d.t.run((ctx) => ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique());
    expect(row).not.toBeNull();
    expect(row).not.toHaveProperty("commissionMode");
    expect(await d.t.run((ctx) => ctx.db.query("adminAuditLog").collect())).toHaveLength(0);
  });

  test("with no mode stored, recalculation refuses without creating a commission or journal", async () => {
    const d = await seedDealer("unset_recalc");
    const saleId = await d.completeSale();
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expect(d.as.mutation(api.sales.recalculateCommission, { orgId: d.orgId, saleId }))
      .rejects.toThrow(/automatic commission modes/i);
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
    expect(await d.commissionPayableMinor()).toBe(0);
  });

  test.each(["AUTO_MEMBER", "AUTO_TIERS"] as const)("explicit %s still accrues and keeps its stored opt-in", async (mode) => {
    const d = await seedDealer(`explicit_${mode}`, mode);
    const saleId = await d.completeSale();
    expect((await d.t.run((ctx) => ctx.db.get(saleId)))?.commissionAmount).toBe(500);
    expect(await d.commissionPayableMinor()).toBe(50_000);
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe(mode);
    const settings = await d.t.run((ctx) => ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique());
    expect(settings?.commissionMode).toBe(mode);
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expect(d.as.mutation(api.sales.recalculateCommission, { orgId: d.orgId, saleId })).rejects.toThrow(/correction workflow/i);
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test("manager entry under the unset MANUAL default posts once and payroll clears only the payable", async () => {
    const mode = "unset";
    const d = await seedDealer("manual_unset");
    const saleId = await d.completeSale();
    expect((await d.t.run((ctx) => ctx.db.get(saleId)))?.commissionAmount).toBeUndefined();
    expect(await d.commissionPayableMinor()).toBe(0);
    const managerId = await d.t.run((ctx) => ctx.db.insert("users", { clerkId: `manager_${mode}`, email: `manager_${mode}@example.com`, name: "Manager" }));
    const roleId = await d.t.run((ctx) => ctx.db.insert("roles", { orgId: d.orgId, name: "MANAGER", permissions: ["view:commissions", "manage:commissions"] }));
    await d.t.run((ctx) => ctx.db.insert("memberships", { orgId: d.orgId, userId: managerId, roleId }));
    const manager = d.t.withIdentity({ subject: `manager_${mode}`, clerkId: `manager_${mode}` });
    const enter = () => manager.mutation(api.sales.setCommissionAmount, { orgId: d.orgId, saleId, commissionAmount: 250 });
    await enter();
    await enter();
    expect(await d.commissionPayableMinor()).toBe(25_000);
    const accrual = await d.t.run(async (ctx) => {
      const entries = await ctx.db.query("journalEntries").withIndex("by_org_source", (q) => q.eq("orgId", d.orgId).eq("sourceType", "sales").eq("sourceId", `commission_${saleId}`)).collect();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ orgId: d.orgId, status: "POSTED", postedBy: managerId });
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", entries[0]._id)).collect();
      return Promise.all(lines.map(async (line) => ({
        account: (await ctx.db.get(line.accountId))?.systemKey,
        orgId: line.orgId,
        salespersonId: line.salespersonId,
        currency: line.currency,
        debitMinor: line.debitMinor,
        creditMinor: line.creditMinor,
      })));
    });
    expect(accrual).toEqual([
      { account: "COMMISSION_EXPENSE", orgId: d.orgId, salespersonId: d.userId, currency: "USD", debitMinor: 25_000, creditMinor: 0 },
      { account: "COMMISSION_PAYABLE", orgId: d.orgId, salespersonId: d.userId, currency: "USD", debitMinor: 0, creditMinor: 25_000 },
    ]);
    const now = new Date();
    const runId = await d.as.mutation(api.payroll.createRun, { orgId: d.orgId, periodYear: now.getUTCFullYear(), periodMonth: now.getUTCMonth() + 1 });
    await d.as.mutation(api.payroll.approveRun, { orgId: d.orgId, runId });
    expect(await d.commissionPayableMinor()).toBe(25_000);
    const item = await d.t.run((ctx) => ctx.db.query("payrollItems").withIndex("by_run", (q) => q.eq("runId", runId)).unique());
    expect(item).toMatchObject({ orgId: d.orgId, userId: d.userId, commissionMinor: 25_000, grossMinor: 25_000, commissionSaleIds: [saleId] });
    await d.as.mutation(api.payroll.payRun, { orgId: d.orgId, runId, method: "CASH" });
    expect(await d.commissionPayableMinor()).toBe(0);
    const expense = await d.t.run(async (ctx) => {
      const account = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", d.orgId).eq("systemKey", "COMMISSION_EXPENSE")).unique();
      if (!account) throw new Error("fixture commission expense missing");
      const lines = await ctx.db.query("journalLines").withIndex("by_org_account", (q) => q.eq("orgId", d.orgId).eq("accountId", account._id)).collect();
      return lines.reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0);
    });
    expect(expense).toBe(25_000);
    expect((await d.t.run((ctx) => ctx.db.get(saleId)))?.commissionPaidAt).toBeTypeOf("number");
  });

  test.each(["AUTO_MEMBER", "AUTO_TIERS"] as const)("explicit %s recalculates an uncomputed commission once", async (mode) => {
    const d = await seedDealer(`recalc_${mode}`, "MANUAL");
    const saleId = await d.completeSale();
    await d.as.mutation(api.orgSettings.setCommissionMode, { orgId: d.orgId, commissionMode: mode });
    if (mode === "AUTO_TIERS") {
      await d.t.run(async (ctx) => {
        const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique();
        if (!row) throw new Error("fixture settings missing");
        await ctx.db.patch(row._id, { commissionTiers: [{ minProfitAmount: 0, commissionPct: 10 }] });
      });
    }
    await d.as.mutation(api.sales.recalculateCommission, { orgId: d.orgId, saleId });
    expect((await d.t.run((ctx) => ctx.db.get(saleId)))?.commissionAmount).toBe(500);
    expect(await d.commissionPayableMinor()).toBe(50_000);
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expect(d.as.mutation(api.sales.recalculateCommission, { orgId: d.orgId, saleId })).rejects.toThrow(/correction workflow/i);
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test("a member without commission authority cannot enter a manual amount", async () => {
    const d = await seedDealer("unauthorized");
    const saleId = await d.completeSale();
    const userId = await d.t.run((ctx) => ctx.db.insert("users", { clerkId: "s778_reader", email: "reader@example.com", name: "Reader" }));
    const roleId = await d.t.run((ctx) => ctx.db.insert("roles", { orgId: d.orgId, name: "VIEWER", permissions: ["view:commissions"] }));
    await d.t.run((ctx) => ctx.db.insert("memberships", { orgId: d.orgId, userId, roleId }));
    const reader = d.t.withIdentity({ subject: "s778_reader", clerkId: "s778_reader" });
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await expect(reader.mutation(api.sales.setCommissionAmount, { orgId: d.orgId, saleId, commissionAmount: 250 })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test("historical AUTO-default accrual survives reads, refused recalculation, and payroll approval", async () => {
    // Reconstruct a pre-fix row with real completion journals, then remove only
    // its mode to represent the old unset organization. This is fixture setup.
    const d = await seedDealer("historical_default", "AUTO_MEMBER");
    const saleId = await d.completeSale();
    await d.t.run(async (ctx) => {
      const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique();
      if (!row) throw new Error("fixture settings missing");
      await ctx.db.patch(row._id, { commissionMode: undefined });
    });
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId });
    await d.as.query(api.sales.listCommissionsPaginated, { orgId: d.orgId, paginationOpts: { numItems: 20, cursor: null } });
    await expect(d.as.mutation(api.sales.recalculateCommission, { orgId: d.orgId, saleId })).rejects.toThrow(/correction workflow/i);
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
    expect(await d.commissionPayableMinor()).toBe(50_000);
    const now = new Date();
    const runId = await d.as.mutation(api.payroll.createRun, { orgId: d.orgId, periodYear: now.getUTCFullYear(), periodMonth: now.getUTCMonth() + 1 });
    await d.as.mutation(api.payroll.approveRun, { orgId: d.orgId, runId });
    expect(await d.commissionPayableMinor()).toBe(50_000);
    expect((await d.t.run((ctx) => ctx.db.get(saleId)))?.commissionAmount).toBe(500);
  });

  // Reproduce a historical AUTO-default accrual without changing its amount or journals.
  async function historicalAccrual(tag: string) {
    const d = await seedDealer(tag, "AUTO_MEMBER");
    const saleId = await d.completeSale();
    await d.t.run(async (ctx) => {
      const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique();
      if (!row) throw new Error("fixture settings missing");
      await ctx.db.patch(row._id, { commissionMode: undefined });
    });
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("MANUAL");
    expect(await d.commissionPayableMinor()).toBe(50_000);
    return { ...d, saleId };
  }

  type HistoricalDealer = Awaited<ReturnType<typeof historicalAccrual>>;

  async function commissionExpenseMinor(d: HistoricalDealer) {
    return d.t.run(async (ctx) => {
      const account = await ctx.db.query("chartOfAccounts").withIndex("by_org_systemKey", (q) => q.eq("orgId", d.orgId).eq("systemKey", "COMMISSION_EXPENSE")).unique();
      if (!account) throw new Error("fixture commission expense missing");
      const lines = await ctx.db.query("journalLines").withIndex("by_org_account", (q) => q.eq("orgId", d.orgId).eq("accountId", account._id)).collect();
      return lines.reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0);
    });
  }

  async function addManager(d: HistoricalDealer, tag: string) {
    const userId = await d.t.run((ctx) => ctx.db.insert("users", { clerkId: tag, email: `${tag}@example.com`, name: "Manager" }));
    const roleId = await d.t.run((ctx) => ctx.db.insert("roles", {
      orgId: d.orgId, name: "Manager", permissions: ["view:commissions", "manage:commissions", "view:sales", "edit:sales", "approve:requests", "manage:finance"],
    }));
    await d.t.run((ctx) => ctx.db.insert("memberships", { orgId: d.orgId, userId, roleId }));
    return { userId, as: d.t.withIdentity({ subject: tag, clerkId: tag }) };
  }

  async function payHistoricalCommission(d: HistoricalDealer, expectedMinor: number) {
    const now = new Date();
    const runId = await d.as.mutation(api.payroll.createRun, { orgId: d.orgId, periodYear: now.getUTCFullYear(), periodMonth: now.getUTCMonth() + 1 });
    await d.as.mutation(api.payroll.approveRun, { orgId: d.orgId, runId });
    expect(await d.commissionPayableMinor()).toBe(expectedMinor);
    const item = await d.t.run((ctx) => ctx.db.query("payrollItems").withIndex("by_run", (q) => q.eq("runId", runId)).unique());
    expect(item).toMatchObject({ orgId: d.orgId, userId: d.userId, commissionMinor: expectedMinor, netMinor: expectedMinor, commissionSaleIds: [d.saleId] });
    await d.as.mutation(api.payroll.payRun, { orgId: d.orgId, runId, method: "CASH" });
    expect(await d.commissionPayableMinor()).toBe(0);
    expect(await commissionExpenseMinor(d)).toBe(expectedMinor);
    expect((await d.t.run((ctx) => ctx.db.get(d.saleId)))?.commissionPaidAt).toBeTypeOf("number");
    const payment = await d.t.run(async (ctx) => {
      const events = await ctx.db.query("accountingEvents").withIndex("by_org_eventType", (q) => q.eq("orgId", d.orgId).eq("eventType", "PAYROLL_PAID")).collect();
      expect(events).toHaveLength(1);
      if (!events[0].journalEntryId) throw new Error("payroll journal missing");
      expect(events[0].status).toBe("POSTED");
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", events[0].journalEntryId!)).collect();
      return Promise.all(lines.map(async (line) => ({ key: (await ctx.db.get(line.accountId))?.systemKey, debitMinor: line.debitMinor, creditMinor: line.creditMinor })));
    });
    expect(payment).toEqual(expect.arrayContaining([
      { key: "COMMISSION_PAYABLE", debitMinor: expectedMinor, creditMinor: 0 },
      { key: "CASH_ON_HAND", debitMinor: 0, creditMinor: expectedMinor },
    ]));
    expect(payment).toHaveLength(2);
    const beforeRetry = await dbSnapshot(d.t, ["journalEntries", "journalLines", "accountingEvents"]);
    await expect(d.as.mutation(api.payroll.payRun, { orgId: d.orgId, runId, method: "CASH" })).rejects.toThrow(/approved payroll run/i);
    expect(await dbSnapshot(d.t, ["journalEntries", "journalLines", "accountingEvents"])).toEqual(beforeRetry);
  }

  test("payroll pays a historical unset-org accrual once without duplicating expense", async () => {
    const d = await historicalAccrual("historical_pay");
    await payHistoricalCommission(d, 50_000);
  });

  async function assertHistoricalAdjustment({ amount, deltaMinor, payableMinor, debitKey, creditKey }: {
    amount: number; deltaMinor: number; payableMinor: number; debitKey: string; creditKey: string;
  }) {
    const d = await historicalAccrual(`historical_adjust_${amount}`);
    const manager = await addManager(d, `historical_manager_${amount}`);
    const edit = () => manager.as.mutation(api.sales.setCommissionAmount, { orgId: d.orgId, saleId: d.saleId, commissionAmount: amount });
    await edit();
    await edit();
    expect(await d.commissionPayableMinor()).toBe(payableMinor);
    expect(await commissionExpenseMinor(d)).toBe(payableMinor);
    await d.t.run(async (ctx) => {
      const accruals = await ctx.db.query("accountingEvents").withIndex("by_org_eventType", (q) => q.eq("orgId", d.orgId).eq("eventType", "COMMISSION_ACCRUED")).collect();
      expect(accruals).toHaveLength(1);
      expect(accruals[0]).toMatchObject({ status: "POSTED", payload: { amountMinor: 50_000 } });
      const adjustments = await ctx.db.query("accountingEvents").withIndex("by_org_eventType", (q) => q.eq("orgId", d.orgId).eq("eventType", "COMMISSION_ADJUSTED")).collect();
      expect(adjustments).toHaveLength(1);
      const adjustment = adjustments[0];
      expect(adjustment).toMatchObject({ status: "POSTED", createdBy: manager.userId, payload: { saleId: d.saleId, deltaMinor } });
      if (!adjustment.journalEntryId) throw new Error("adjustment journal missing");
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", adjustment.journalEntryId!)).collect();
      const actual = await Promise.all(lines.map(async (line) => ({ key: (await ctx.db.get(line.accountId))?.systemKey, debitMinor: line.debitMinor, creditMinor: line.creditMinor })));
      expect(actual).toEqual(expect.arrayContaining([
        { key: debitKey, debitMinor: 12_500, creditMinor: 0 },
        { key: creditKey, debitMinor: 0, creditMinor: 12_500 },
      ]));
      expect(actual).toHaveLength(2);
    });
    await payHistoricalCommission(d, payableMinor);
  }

  test("a manager reduces a historical unset-org accrual with one signed adjustment and payroll pays it", async () => {
    await assertHistoricalAdjustment({ amount: 375, deltaMinor: -12_500, payableMinor: 37_500, debitKey: "COMMISSION_PAYABLE", creditKey: "COMMISSION_EXPENSE" });
  });

  test("a manager increases a historical unset-org accrual with one signed adjustment and payroll pays it", async () => {
    await assertHistoricalAdjustment({ amount: 625, deltaMinor: 12_500, payableMinor: 62_500, debitKey: "COMMISSION_EXPENSE", creditKey: "COMMISSION_PAYABLE" });
  });

  test("cancelling a historical unset-org accrual reverses its ledger exactly once", async () => {
    const d = await historicalAccrual("historical_cancel");
    const manager = await addManager(d, "historical_cancel_manager");
    const cancel = () => manager.as.mutation(api.sales.update, { orgId: d.orgId, saleId: d.saleId, status: "CANCELLED" });
    await cancel();
    expect(await d.commissionPayableMinor()).toBe(0);
    expect(await commissionExpenseMinor(d)).toBe(0);
    await d.t.run(async (ctx) => {
      const events = await ctx.db.query("accountingEvents").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).collect();
      const accruals = events.filter((event) => event.eventType === "COMMISSION_ACCRUED");
      expect(accruals).toHaveLength(1);
      expect(accruals[0].status).toBe("REVERSED");
      const reversals = events.filter((event) => event.reversalOfEventId === accruals[0]._id);
      expect(reversals).toHaveLength(1);
      expect(reversals[0].status).toBe("POSTED");
      if (!reversals[0].journalEntryId) throw new Error("commission reversal journal missing");
      const lines = await ctx.db.query("journalLines").withIndex("by_journal_entry", (q) => q.eq("journalEntryId", reversals[0].journalEntryId!)).collect();
      const actual = await Promise.all(lines.map(async (line) => ({ key: (await ctx.db.get(line.accountId))?.systemKey, debitMinor: line.debitMinor, creditMinor: line.creditMinor })));
      expect(actual).toEqual(expect.arrayContaining([
        { key: "COMMISSION_PAYABLE", debitMinor: 50_000, creditMinor: 0 },
        { key: "COMMISSION_EXPENSE", debitMinor: 0, creditMinor: 50_000 },
      ]));
      expect(actual).toHaveLength(2);
    });
    const beforeRetry = await dbSnapshot(d.t, ["journalEntries", "journalLines", "accountingEvents"]);
    await cancel();
    expect(await dbSnapshot(d.t, ["journalEntries", "journalLines", "accountingEvents"])).toEqual(beforeRetry);
  });

  test("an old org without a settings row reads MANUAL without stamping a mode", async () => {
    const d = await seedDealer("no_settings");
    await d.t.run(async (ctx) => {
      const row = await ctx.db.query("orgSettings").withIndex("by_org", (q) => q.eq("orgId", d.orgId)).unique();
      if (row) await ctx.db.delete(row._id);
    });
    const before = await dbSnapshot(d.t, Object.keys(schema.tables));
    expect(await d.as.query(api.orgSettings.getCommissionMode, { orgId: d.orgId })).toBe("MANUAL");
    expect(await dbSnapshot(d.t, Object.keys(schema.tables))).toEqual(before);
  });

  test("an explicit MANUAL accrues nothing at completion; the manager enters the amount and it accrues then", async () => {
    const d = await seedDealer("manual", "MANUAL");
    const saleId = await d.completeSale();
    const sale = await d.t.run((ctx) => ctx.db.get(saleId));
    expect(sale?.commissionAmount ?? null).toBeNull();
    expect(await d.commissionPayableMinor()).toBe(0);

    await d.as.mutation(api.sales.setCommissionAmount, { orgId: d.orgId, saleId, commissionAmount: 250 });
    expect(await d.commissionPayableMinor()).toBe(25_000);
  });
});
