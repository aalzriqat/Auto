// @vitest-environment node
// SCRUM-997 (owner ruling 2026-11-30, SCRUM-997 comment 26459): the sales and profit report returns the live pre-system
// recognitions of its period as ONE separate figure, `preSystemResult`, beside the sale-row totals. Recognitions here come
// through the real request and approval doors. Evidence boundary: convex-test, not the Convex runtime; it serialises, so
// nothing here says anything about concurrent callers.
import { afterEach, describe, expect, test, vi } from "vitest";
import { convexTestWithComponents } from "../test-utils/convexTest";
import {
  approveArgs, approveRecognition, approveUndo, dismissRecognition, NET_RESULT, netApproveArgs, netRequestArgs, requestArgs, requestRecognition,
  requestUndo, seedPreSystem, undoArgs, type Seed, type SeedOptions,
} from "../test-utils/preSystemRecognitionFixture";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_ROLE_TEMPLATES } from "./utils/permissions";

afterEach(() => { vi.useRealTimers(); });

async function seed(options: SeedOptions = {}) {
  await import("./accountingOutbox");
  return seedPreSystem(convexTestWithComponents(schema, import.meta.glob("./**/*.*s")), options);
}

const NOVEMBER_END = Date.UTC(2026, 10, 30, 23, 59, 59, 999);
const report = (s: Seed, who: Seed["reviewer"] = s.reviewer, startDate = s.windowStart, endDate = NOVEMBER_END) =>
  who.query(api.reports.getSalesAndProfitReport, { orgId: s.orgId, startDate, endDate });
const figure = async (s: Seed, startDate = s.windowStart, endDate = NOVEMBER_END) => (await report(s, s.reviewer, startDate, endDate))?.preSystemResult;

async function netRecognised(s: Seed) {
  const { recognitionId } = await s.preparer.mutation(requestRecognition, netRequestArgs(s));
  await s.reviewer.mutation(approveRecognition, netApproveArgs(s, recognitionId));
  return recognitionId;
}
const SALES_ONLY = { salesMinor: 5_000_000, costMinor: 2_000_000 };
async function salesAndCostRecognised(s: Seed) {
  const { recognitionId } = await s.preparer.mutation(requestRecognition, requestArgs(s, SALES_ONLY));
  await s.reviewer.mutation(approveRecognition, approveArgs(s, recognitionId, { expectedSalesMinor: SALES_ONLY.salesMinor, expectedCostMinor: SALES_ONLY.costMinor }));
  return recognitionId;
}
async function memberWith(s: Seed, clerkId: string, permissions: string[]) {
  await s.t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { clerkId, email: `${clerkId}@example.test` });
    const roleId = await ctx.db.insert("roles", { orgId: s.orgId, name: clerkId, permissions: permissions as never });
    await ctx.db.insert("memberships", { orgId: s.orgId, userId, roleId });
  });
  return s.t.withIdentity({ subject: clerkId });
}

// Seeding the organisation (chart, periods, a posted opening) takes seconds, so the default 5 s limit is too tight.
describe("SCRUM-997 the sales report returns the recognised pre-system result as a separate figure", { timeout: 60000 }, () => {
  test("one approved net-only recognition inside the period is returned with its exact amount and basis", async () => {
    const s = await seed();
    const before = await report(s);
    expect(before?.preSystemResult).toEqual({ status: "NONE" });
    await netRecognised(s);
    const after = await report(s);
    expect(after?.preSystemResult).toEqual({
      status: "AVAILABLE", amountMinor: NET_RESULT, currency: "JOD", windowStart: s.windowStart, windowEnd: s.windowEnd, recognitionCount: 1, basis: "NET_ONLY",
    });
    // Never folded into the sale-row figures.
    expect({ ...after, preSystemResult: undefined }).toEqual({ ...before, preSystemResult: undefined });
    expect(after?.totalProfit).toBe(before?.totalProfit);
  });

  test("one approved sales-and-cost recognition is returned as its margin with the sales-and-cost basis", async () => {
    const s = await seed();
    await salesAndCostRecognised(s);
    expect(await figure(s)).toMatchObject({ status: "AVAILABLE", amountMinor: 3_000_000, recognitionCount: 1, basis: "SALES_AND_COST" });
  });

  test("the period is inclusive at the recognition's accounting date and exact one millisecond and one day outside it", async () => {
    const s = await seed();
    await netRecognised(s);
    const day = 86_400_000;
    expect(await figure(s, s.windowStart, s.windowEnd - day)).toEqual({ status: "NONE" });
    expect(await figure(s, s.windowStart, s.windowEnd - 1)).toEqual({ status: "NONE" });
    expect(await figure(s, s.windowEnd + 1, s.windowEnd + 10 * day)).toEqual({ status: "NONE" });
    expect(await figure(s, s.windowEnd + day, s.windowEnd + 10 * day)).toEqual({ status: "NONE" });
    expect(await figure(s, s.windowEnd, s.windowEnd + 10 * day)).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT });
    expect(await figure(s, s.windowStart, s.windowEnd)).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT });
  });

  test("two live recognitions, one net-only and one sales-and-cost, are summed with the mixed basis", async () => {
    const s = await seed();
    await netRecognised(s);
    await salesAndCostRecognised(s);
    expect(await figure(s)).toEqual({
      status: "AVAILABLE", amountMinor: NET_RESULT + 3_000_000, currency: "JOD", windowStart: s.windowStart, windowEnd: s.windowEnd, recognitionCount: 2, basis: "MIXED",
    });
  });

  test("an undo request still counts, an approved undo removes it, and a pending or dismissed request never counts", async () => {
    const s = await seed();
    const { recognitionId: pendingId } = await s.preparer.mutation(requestRecognition, netRequestArgs(s));
    expect(await figure(s)).toEqual({ status: "NONE" });
    await s.reviewer.mutation(dismissRecognition, { orgId: s.orgId, recognitionId: pendingId });
    expect(await figure(s)).toEqual({ status: "NONE" });
    const recognitionId = await netRecognised(s);
    expect(await figure(s)).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT });
    await s.reviewer.mutation(requestUndo, undoArgs(s, recognitionId));
    expect(await figure(s)).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT, recognitionCount: 1 });
    await s.preparer.mutation(approveUndo, netApproveArgs(s, recognitionId));
    expect(await figure(s)).toEqual({ status: "NONE" });
  });

  test("a reader with view:reports and view:cost_price but without view:finance gets withheld and no figure", async () => {
    const s = await seed();
    await netRecognised(s);
    const manager = DEFAULT_ROLE_TEMPLATES.find((template) => template.name === "MANAGER");
    if (!manager) throw new Error("MANAGER template missing");
    expect(manager.permissions).not.toContain("view:finance");
    const asManager = await memberWith(s, "s997-manager", [...manager.permissions]);
    const result = await report(s, asManager);
    expect(result?.preSystemResult).toEqual({ status: "WITHHELD" });
    expect(JSON.stringify(result)).not.toContain(String(NET_RESULT));
    // The same caller is withheld when there is nothing to hide, so absence is never a signal.
    const empty = await seed();
    const managerOfEmpty = await memberWith(empty, "s997-manager-empty", [...manager.permissions]);
    expect((await report(empty, managerOfEmpty))?.preSystemResult).toEqual({ status: "WITHHELD" });
  });

  test("the system owner and a finance reader see the figure, and a reader without view:cost_price still gets the whole report as null", async () => {
    const s = await seed();
    await netRecognised(s);
    expect((await report(s, s.owner))?.preSystemResult).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT });
    expect((await report(s, s.reviewer))?.preSystemResult).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT });
    const noCost = await memberWith(s, "s997-no-cost", ["view:reports", "view:finance"]);
    expect(await report(s, noCost)).toBeNull();
  });

  test("a reader holding exactly view:reports, view:cost_price and view:finance, neither owner nor finance manager, sees the figure", async () => {
    const s = await seed();
    await netRecognised(s);
    const reader = await memberWith(s, "s997-finance-reader", ["view:reports", "view:cost_price", "view:finance"]);
    expect((await report(s, reader))?.preSystemResult).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT, recognitionCount: 1, basis: "NET_ONLY" });
  });

  test("another organisation's recognition is never read into this organisation's report", async () => {
    const s = await seed({ otherOrgOpening: true });
    await s.t.run(async (ctx) => {
      const otherDraft = (await ctx.db.query("openingBalanceDrafts").collect()).find((row) => row.orgId === s.otherOrgId);
      if (!otherDraft) throw new Error("Missing other-organisation opening");
      await ctx.db.insert("openingPreSystemRecognitions", {
        orgId: s.otherOrgId, openingDraftId: otherDraft._id, status: "APPROVED", netResultMinor: 1_111_000, currency: "JOD",
        windowStart: s.windowStart, windowEnd: s.windowEnd, reason: "Synthetic other organisation", requestedBy: s.crossOrgAdminId, requestedAt: 1,
      });
    });
    expect(await figure(s)).toEqual({ status: "NONE" });
    await netRecognised(s);
    expect(await figure(s)).toMatchObject({ status: "AVAILABLE", amountMinor: NET_RESULT, recognitionCount: 1 });
    const other = await s.crossOrgAdmin.query(api.reports.getSalesAndProfitReport, { orgId: s.otherOrgId, startDate: s.windowStart, endDate: NOVEMBER_END });
    expect(other?.preSystemResult).toMatchObject({ status: "AVAILABLE", amountMinor: 1_111_000, recognitionCount: 1 });
  });

  test("a recognition in a currency other than the report's is unavailable, never a partial or converted sum", async () => {
    const s = await seed();
    const recognitionId = await netRecognised(s);
    await s.t.run((ctx) => ctx.db.patch(recognitionId as Id<"openingPreSystemRecognitions">, { currency: "USD" }));
    expect(await figure(s)).toEqual({ status: "UNAVAILABLE", reason: "REPORT_CURRENCY_DIFFERS" });
  });
});
